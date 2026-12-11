import { useEffect, useState } from 'react'
import type { CapabilityGrant, GrantView, RuntimeInfo, Session } from '@harnessdesk/protocol'

import { Row, Switch, ToolFold, ToolGroup, ToolProse } from '../design'
import { ShieldIcon } from './Icons'
import { accessModel, limited, withFolder } from '../lib/grants'
import { folderName } from '../lib/projects'
import { sanitizeText } from '../lib/sanitize'
import { useSnapshot, useStore } from '../state/context'

/**
 * The limits the host holds this conversation to. The host lays a view over a conversation's settings only where there is something
 * to say, so for a conversation nothing limits it is asked for, and asked again when limits that were announced are gone. What it
 * answered for one conversation is never shown for another.
 */
const useGrantView = (session: Session): GrantView | undefined => {
  const store = useStore()
  const announced = session.settings?.grant
  const key = `${session.runtime}/${session.id}`
  const [asked, setAsked] = useState<{ readonly key: string; readonly view: GrantView | null } | null>(null)
  const needed = announced === undefined
  useEffect(() => {
    if (!needed) return
    let current = true
    void store.grantView(session.runtime, session.id).then((view) => { if (current) setAsked({ key, view: view ?? null }) })
    return () => { current = false }
  }, [store, session.runtime, session.id, key, needed])
  return announced ?? (asked?.key === key ? asked.view ?? undefined : undefined)
}

/**
 * What a conversation may change and whom it may ask, as HarnessDesk holds it to, and whether its agent holds it too or is only
 * asked to. The one line says both, as the ceiling's does, so a limit that is only asked is never read as one that is held.
 *
 * Every folder is named as its agent announced it, which is text from outside: it is shown as plain text and acted on as it was
 * named, so what a person switches is what the host is asked to change.
 */
export const AccessFold = ({ session, runtime }: { session: Session; runtime: RuntimeInfo | undefined }) => {
  const store = useStore(), snapshot = useSnapshot()
  const view = useGrantView(session)
  const folders = [session.cwd, ...(session.settings?.workspaceRoots ?? [])].filter((one, i, all) => all.indexOf(one) === i)
  const name = (id: string) => sanitizeText(snapshot.runtimes.find((one) => one.id === id)?.presentation.name ?? id)
  const model = accessModel(view, folders, runtime?.grantControls?.write, name)
  // A conversation nothing limits, that the host will not take limits on, has nothing to offer: no switch that cannot be turned.
  if (!model || !model.limited && !model.editable) return null
  const grant = view?.grant ?? null
  const set = (next: CapabilityGrant | null) => void store.setGrant(session.runtime, session.id, next)
  const detail = model.hold?.detail ? sanitizeText(model.hold.detail) : undefined
  // The adapter's own words for what switching a folder off does: one sentence for every folder, so it is said once.
  const consequence = model.folders.find((folder) => folder.consequence)?.consequence
  return <ToolFold icon={<ShieldIcon />} title={detail} label={`Access · ${model.summary}${model.hold ? ` · ${model.hold.label}` : ''}`}>
    {model.from && <ToolProse>{model.from}</ToolProse>}
    <Row title="Limit what this conversation may change" control={
      <Switch checked={model.limited} disabled={!model.editable} aria-label="Limit what this conversation may change" onCheckedChange={(on: boolean) => set(limited(on, folders))} />
    } />
    {model.folders.length > 0 && <ToolGroup label="Can change files in">
      {model.folders.map((folder) => {
        const path = sanitizeText(folder.path), label = folderName(path)
        return <Row key={folder.path} title={label} desc={path} truncateDesc control={
          <Switch checked={folder.on} disabled={!model.editable} aria-label={`Can change files in ${label}`} onCheckedChange={(on: boolean) => set(withFolder(grant, folders, folder.path, on))} />
        } />
      })}
      {consequence && <ToolProse variant="note">{sanitizeText(consequence)}</ToolProse>}
      {model.facts.map((fact) => <ToolProse key={fact} variant="note">{fact}</ToolProse>)}
    </ToolGroup>}
    {model.limited && grant && model.folders.length > 0 && <Row title="Desk tools read only these folders" control={
      <Switch checked={model.readsOnlyThese} disabled={!model.editable} aria-label="Desk tools read only these folders" onCheckedChange={(on: boolean) => set({ ...grant, read: on ? 'write' : 'any' })} />
    } />}
    {model.asks && <Row title="May ask other agents" desc={model.asks.length ? model.asks.join(', ') : 'Nobody'} />}
    {detail && <ToolProse>{detail}</ToolProse>}
  </ToolFold>
}
