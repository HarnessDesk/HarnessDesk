import { useEffect, useState } from 'react'
import { signInSite, type SavedSignIn, type SignInsView } from '@harnessdesk/protocol'

import {
  Button, Chip, ConfirmDialog, Dialog, EmptyState, Field, FormStack, Input, MenuNote,
  Note, Row, Rows, SectionHead, SettingsRowMenu,
} from '../design'
import { useDestinationActive } from '../panels/destination-page'
import { useStore } from '../state/context'

function SignInDialog({ account, close, saved }: {
  account?: SavedSignIn
  close(): void
  saved(view: SignInsView): void
}) {
  const store = useStore()
  const [address, setAddress] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [seed, setSeed] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const site = signInSite(address, true)
  const ready = !!password && (!!account || (!!site && !!username.trim()))
  const save = async () => {
    if (!ready || busy) return
    setBusy(true)
    setError('')
    try {
      const view = account ? await store.replaceSignIn(account.id, password) :
        await store.addSignIn({ site: address.trim(), username: username.trim(), password, ...(seed.trim() ? { seed } : {}) })
      saved(view)
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : ''
      if (message.includes('valid base32')) setError('Enter a valid base32 one-time-code key.')
      else if (message.includes('already saved')) setError('That username is already saved for this site.')
      else setError('Could not save this sign-in. Check your details and try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      title={account ? 'Replace password' : 'Add a saved sign-in'}
      description={account ? `${account.label} · ${account.username}` : undefined}
      onClose={() => { if (!busy) close() }}
      footer={<>
        <Button disabled={busy || !ready} onClick={() => void save()}>{busy ? 'Saving…' : account ? 'Replace password' : 'Save sign-in'}</Button>
        <Button variant="secondary" disabled={busy} onClick={close}>Cancel</Button>
      </>}
    >
      <FormStack>
        {!account && <>
          <Field label="Site" hint={site ? `Saved for ${site.label}` : 'Enter a URL or host.'}
            error={address.trim() && !site ? 'Use an HTTPS address or a local site.' : undefined}>
            {control => <Input {...control} autoFocus autoComplete="off" value={address} onChange={e => setAddress(e.target.value)} />}
          </Field>
          <Field label="Username">
            {control => <Input {...control} autoComplete="off" value={username} onChange={e => setUsername(e.target.value)} />}
          </Field>
        </>}
        <Field label={account ? 'New password' : 'Password'}>
          {control => <Input {...control} type="password" autoFocus={!!account} autoComplete="off" onChange={e => setPassword(e.target.value)} />}
        </Field>
        {!account && <Field label="One-time-code key" optional hint="Use the base32 key from the site’s setup page.">
          {control => <Input {...control} type="password" autoComplete="off" onChange={e => setSeed(e.target.value)} />}
        </Field>}
      </FormStack>
      {error && <Note tone="bad">{error}</Note>}
    </Dialog>
  )
}

export function SavedSignIns() {
  const store = useStore()
  const active = useDestinationActive()
  const [view, setView] = useState<SignInsView>()
  const [failed, setFailed] = useState(false)
  const [reload, setReload] = useState(0)
  const [editing, setEditing] = useState<SavedSignIn | 'add'>()
  const [removing, setRemoving] = useState<SavedSignIn>()
  const [busy, setBusy] = useState(false)
  const [removeFailed, setRemoveFailed] = useState(false)
  useEffect(() => {
    if (!active) { setEditing(undefined); setRemoving(undefined); return }
    if (!store.listSignIns) return
    let live = true
    setFailed(false)
    setView(undefined)
    void store.listSignIns().then(next => { if (live) setView(next) }, () => { if (live) setFailed(true) })
    return () => { live = false }
  }, [active, store, reload])

  const remove = async () => {
    if (!removing || busy) return
    setBusy(true)
    try {
      setView(await store.removeSignIn(removing.id))
      setRemoving(undefined)
    } catch {
      setRemoveFailed(true)
    } finally {
      setBusy(false)
    }
  }

  if (!store.listSignIns) return null
  return <>
    <SectionHead name="Saved sign-ins" level="label" action={
      <Button variant="secondary" size="sm" disabled={!view?.available} onClick={() => setEditing('add')}>Add…</Button>
    } />
    <Rows aria-label="Saved sign-ins">
      {failed && <Row title="Could not load saved sign-ins" control={<Button size="sm" variant="secondary" onClick={() => setReload(n => n + 1)}>Retry</Button>} />}
      {!failed && !view && <Row title="Loading saved sign-ins…" />}
      {view?.items.length === 0 && <EmptyState variant="row" title="No saved sign-ins" description="Let the browser sign in with your approval." />}
      {view?.items.map(item => <Row
        key={item.id}
        title={item.label}
        tooltip={item.label}
        titleChip={item.hasCode ? <Chip tone="neutral">One-time code</Chip> : undefined}
        desc={`${item.username} · ${item.lastUsed ? 'Last used ' + new Date(item.lastUsed).toLocaleString() : 'Never used'}`}
        control={<SettingsRowMenu name={item.username} location={item.label}
          action={view.available ? { label: 'Replace password…', onClick: () => setEditing(item) } : undefined}
          onRemove={() => { setRemoveFailed(false); setRemoving(item) }} />}
      />)}
    </Rows>
    {view && <MenuNote>{view.available ? `Stored with ${view.protection} encryption` : `Cannot save sign-ins with the current protection (${view.protection}).`}</MenuNote>}
    {active && editing && <SignInDialog account={editing === 'add' ? undefined : editing} close={() => setEditing(undefined)}
      saved={next => { setView(next); setEditing(undefined) }} />}
    {active && removing && <ConfirmDialog title="Remove saved sign-in?" confirmLabel="Remove sign-in" tone="destructive"
      busy={busy} onCancel={() => setRemoving(undefined)} onConfirm={() => void remove()}>
      {removeFailed ? 'Could not remove this sign-in. Try again.' :
        `Forget the saved sign-in for ${removing.username} on ${removing.label}. This keeps any active session open.`}
    </ConfirmDialog>}
  </>
}
