import { useEffect, useRef, useState } from 'react'
import {
  PLUGIN_SECRET_MIN_LENGTH,
  PLUGIN_SECRET_VERBATIM_FIELDS,
  type PluginInstance,
  type PluginSecretKind,
  type PluginSecretOwner,
  type PluginSecretStatus,
  type PluginSecretValue,
  type PluginSecretsView,
} from '@harnessdesk/protocol'

import {
  Button, Chip, ConfirmDialog, Dialog, Field, FormStack, Input, MenuNote, NativeSelect, Note, Row, Rows, Section,
  SettingsRowMenu,
} from '../design'
import { useDestinationActive } from '../panels/destination-page'
import { useStore } from '../state/context'
import { useLeadCalled } from './use-lead-name'

/**
 * A plugin's secrets, on its own page.
 *
 * The plugin declared them in its manifest; the person enters each one here,
 * once. From then on the page says only that it is set, whose it is and the
 * role it carries — the value went to the host and never comes back. The host
 * signs the plugin's requests with it; the plugin itself sees it only when
 * its manifest asked to read it and the Access list above says so.
 */

/** What each kind is called on the page. */
export const SECRET_KIND_LABEL: Record<PluginSecretKind, string> = {
  bearer: 'Token',
  basic: 'Username and password',
  'asc-jwt': 'App Store Connect API key',
  'google-service-account': 'Google service account',
}

/** One field of a kind's form. Every one is entered without being shown. */
interface SecretField {
  readonly key: string
  readonly label: string
  readonly hidden: boolean
  /** A file the field can be filled from, by its extensions. */
  readonly file?: string
  readonly hint?: string
}

const FIELDS: Record<PluginSecretKind, readonly SecretField[]> = {
  bearer: [{ key: 'token', label: 'Token', hidden: true }],
  basic: [
    { key: 'username', label: 'Username', hidden: false },
    { key: 'password', label: 'Password', hidden: true },
  ],
  'asc-jwt': [
    { key: 'issuerId', label: 'Issuer ID', hidden: false },
    { key: 'keyId', label: 'Key ID', hidden: false },
    { key: 'privateKey', label: 'Private key', hidden: true, file: '.p8,.pem', hint: 'Paste the .p8 file’s contents, or choose the file.' },
  ],
  'google-service-account': [
    { key: 'serviceAccount', label: 'Key file', hidden: true, file: '.json,application/json', hint: 'Paste the JSON key, or choose the file.' },
  ],
}

/** A filled form as the value the wire takes, or null while a field is empty. */
const valueOf = (kind: PluginSecretKind, fields: Readonly<Record<string, string>>): PluginSecretValue | null => {
  const read: Record<string, string> = {}
  for (const field of FIELDS[kind]) {
    const typed = fields[field.key] ?? ''
    const one = PLUGIN_SECRET_VERBATIM_FIELDS.has(field.key) ? typed : typed.trim()
    if (!one.trim() || (field.hidden && one.length < PLUGIN_SECRET_MIN_LENGTH)) return null
    read[field.key] = one
  }
  return { kind, ...read } as PluginSecretValue
}

/** Why a typed secret cannot be saved yet: it is too short to keep out of what a service echoes. */
const tooShort = (field: SecretField, text: string | undefined): string | undefined => {
  const one = PLUGIN_SECRET_VERBATIM_FIELDS.has(field.key) ? text : text?.trim()
  return field.hidden && text?.trim() && one && one.length < PLUGIN_SECRET_MIN_LENGTH ? `At least ${PLUGIN_SECRET_MIN_LENGTH} characters.` : undefined
}

/** The field a file fills: read in the window, shown as the file's name, never as its text. */
const SecretFileField = ({ field, picked, onValue, disabled }: {
  field: SecretField
  picked: string | null
  onValue(text: string, from: string | null): void
  disabled: boolean
}) => {
  const picker = useRef<HTMLInputElement>(null)
  return (
    <Field label={field.label} hint={picked ? `From ${picked}` : field.hint}>
      {control => <>
        <Input {...control} type="password" autoComplete="off" disabled={disabled}
          placeholder={picked ? 'Chosen from a file' : undefined}
          onChange={e => onValue(e.target.value, null)} />
        <div>
          <Button variant="secondary" size="sm" disabled={disabled} onClick={() => picker.current?.click()}>Choose file…</Button>
          <Input ref={picker} type="file" accept={field.file} hidden aria-label={`${field.label} file`} onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void file.text().then(text => onValue(text, file.name), () => onValue('', null))
          }} />
        </div>
      </>}
    </Field>
  )
}

function SecretDialog({ pluginId, secret, close, saved }: {
  pluginId: string
  secret: PluginSecretStatus
  close(): void
  saved(view: PluginSecretsView): void
}) {
  const store = useStore()
  const lead = useLeadCalled()
  const [fields, setFields] = useState<Record<string, string>>({})
  const [files, setFiles] = useState<Record<string, string | null>>({})
  const [owner, setOwner] = useState<PluginSecretOwner>(secret.owner ?? 'person')
  const [role, setRole] = useState(secret.role ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const value = valueOf(secret.kind, fields)
  const set = (key: string, text: string) => setFields(now => ({ ...now, [key]: text }))
  const save = async () => {
    if (!value || busy) return
    setBusy(true)
    setError('')
    try {
      saved(await store.setPluginSecret({ pluginId, name: secret.name, value, owner, role: role.trim() }))
    } catch {
      setError('Could not save this secret. Check what you entered and try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      title={secret.set ? `Replace ${secret.label}` : secret.label}
      description={SECRET_KIND_LABEL[secret.kind]}
      onClose={() => { if (!busy) close() }}
      footer={<>
        <Button disabled={busy || !value} onClick={() => void save()}>{busy ? 'Saving…' : secret.set ? 'Replace' : 'Save'}</Button>
        <Button variant="secondary" disabled={busy} onClick={close}>Cancel</Button>
      </>}
    >
      <FormStack>
        {FIELDS[secret.kind].map((field, at) => field.file
          ? <SecretFileField key={field.key} field={field} picked={files[field.key] ?? null} disabled={busy}
              onValue={(text, from) => { set(field.key, text); setFiles(now => ({ ...now, [field.key]: from })) }} />
          : <Field key={field.key} label={field.label} error={tooShort(field, fields[field.key])}>
              {control => <Input {...control} type={field.hidden ? 'password' : 'text'} autoComplete="off" autoFocus={at === 0}
                disabled={busy} onChange={e => set(field.key, e.target.value)} />}
            </Field>)}
        <Field label="Whose it is">
          {control => <NativeSelect {...control} value={owner} disabled={busy}
            onChange={e => setOwner(e.target.value === 'lead' ? 'lead' : 'person')}>
            <option value="person">Yours</option>
            <option value="lead">{lead.replace(/^the /, 'The ')}’s</option>
          </NativeSelect>}
        </Field>
        <Field label="Role" optional hint="The role this key has with the service, as the service names it.">
          {control => <Input {...control} autoComplete="off" value={role} maxLength={120} disabled={busy} onChange={e => setRole(e.target.value)} />}
        </Field>
      </FormStack>
      {error && <Note tone="bad">{error}</Note>}
    </Dialog>
  )
}

/** Whose a set secret is, and its role, as one line. */
const ownerLine = (secret: PluginSecretStatus, lead: string): string =>
  [SECRET_KIND_LABEL[secret.kind], secret.set ? (secret.owner === 'lead' ? `${lead.replace(/^the /, 'The ')}’s` : 'Yours') : null, secret.set ? secret.role : null]
    .filter(Boolean).join(' · ')

export function PluginSecrets({ plugin }: { plugin: PluginInstance }) {
  const store = useStore()
  const active = useDestinationActive()
  const lead = useLeadCalled()
  const pluginId = plugin.identity.id
  const [view, setView] = useState<PluginSecretsView>()
  const [failed, setFailed] = useState(false)
  const [reload, setReload] = useState(0)
  const [editing, setEditing] = useState<PluginSecretStatus>()
  const [removing, setRemoving] = useState<PluginSecretStatus>()
  const [busy, setBusy] = useState(false)
  const [removeFailed, setRemoveFailed] = useState(false)
  useEffect(() => {
    if (!active) { setEditing(undefined); setRemoving(undefined); return }
    if (!store.listPluginSecrets) return
    let live = true
    setFailed(false)
    void store.listPluginSecrets(pluginId).then(next => { if (live) setView(next) }, () => { if (live) setFailed(true) })
    return () => { live = false }
  }, [active, store, pluginId, reload])

  const remove = async () => {
    if (!removing || busy) return
    setBusy(true)
    try {
      setView(await store.removePluginSecret(pluginId, removing.name))
      setRemoving(undefined)
    } catch {
      setRemoveFailed(true)
    } finally {
      setBusy(false)
    }
  }

  if (!store.listPluginSecrets || plugin.permissions.secrets.length === 0) return null
  return (
    <Section title="Secrets" level="heading">
      <Rows>
        {failed && <Row title="Could not load this plugin’s secrets" control={<Button size="sm" variant="secondary" onClick={() => setReload(n => n + 1)}>Retry</Button>} />}
        {!failed && !view && <Row title="Loading secrets…" />}
        {view?.items.map(item => <Row
          key={item.name}
          title={item.label}
          tooltip={item.hosts ? `${item.label} · sent only to ${item.hosts.join(', ')}` : item.label}
          titleChip={item.set ? undefined : <Chip tone="neutral">Not set</Chip>}
          desc={ownerLine(item, lead)}
          control={item.set
            ? <SettingsRowMenu name={item.label}
                action={view.available ? { label: 'Replace…', onClick: () => setEditing(item) } : undefined}
                onRemove={() => { setRemoveFailed(false); setRemoving(item) }} />
            : <Button variant="outline" size="sm" disabled={!view.available} onClick={() => setEditing(item)}>Enter…</Button>}
        />)}
      </Rows>
      {view && <MenuNote>{view.available
        ? `Stored with ${view.protection} encryption. The plugin’s requests are signed with them; the value is never shown again.`
        : `Cannot store secrets with the current protection (${view.protection}).`}</MenuNote>}
      {active && editing && <SecretDialog pluginId={pluginId} secret={editing} close={() => setEditing(undefined)}
        saved={next => { setView(next); setEditing(undefined) }} />}
      {active && removing && <ConfirmDialog title={`Remove ${removing.label}?`} confirmLabel="Remove secret" tone="destructive"
        busy={busy} onCancel={() => setRemoving(undefined)} onConfirm={() => void remove()}>
        {removeFailed ? 'Could not remove this secret. Try again.' :
          `${plugin.identity.name} can no longer sign requests with it until it is entered again.`}
      </ConfirmDialog>}
    </Section>
  )
}
