import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { ACCOUNT_SIGN_IN_LOST, ACCOUNT_SIGN_IN_LOST_HERE, type HarnessDeskAccountStatus, type HostParams, type PhoneRelayState } from '@harnessdesk/protocol'
import { ActionError, Banner, BannerAction, Button, Chip, CodeText, ConfirmDialog, CopyButton, Dialog, PersonFace, Input, Note, NoticeHost, Row, RowAction, Rows, RowValue, Section, SectionHead, Spinner, Switch } from '../design'
import { useSnapshot, useStore } from '../state/context'
import { shownDeskName } from '../lib/accounts'
import { formatAge } from '../lib/usage'
import { LINKED_WORD, linkedKind, linkedTitle, onlyPhones, type LinkedKind } from '../lib/linked-devices'
import { AgentIcon, GlobeIcon, MobileIcon, ResponsiveIcon } from './Icons'

const LINKED_MARK: Readonly<Record<LinkedKind, ReactNode>> = { phone: <MobileIcon size={16} />, browser: <GlobeIcon size={16} />, assistant: <AgentIcon size={16} />, device: <ResponsiveIcon size={16} /> }

/** Account actions always return the host's current state; no credentials enter the renderer. */
export const useHarnessDeskAccountAction = () => {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (action: () => Promise<void>): Promise<boolean> => {
    if (busy) return false
    setBusy(true)
    setError(null)
    try { await action(); return true }
    catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
      return false
    }
    finally { setBusy(false) }
  }
  return { busy, error, run }
}

/**
 * The page to sign in on, as a person would type it on another device: host and path, without the scheme or the code
 * (the card shows the code beside it). Only a web address is named: a malformed approval URL must not name a
 * different service, nor be offered to copy.
 */
const signInPage = (verifyUrl: string): string | null => {
  try {
    const url = new URL(verifyUrl)
    if ((url.protocol === 'https:' || url.protocol === 'http:') && url.hostname) return `${url.host}${url.pathname === '/' ? '' : url.pathname}`
  } catch { /* Named as "your browser" below. */ }
  return null
}

export const HarnessDeskSignInPending = () => {
  const store = useStore()
  const { harnessDeskAccount: status } = useSnapshot()
  const { busy, error, run } = useHarnessDeskAccountAction()
  const [copyFailed, setCopyFailed] = useState(false)
  if (status?.status !== 'pending' || !status.pending) return null
  const { userCode, verifyUrl, openFailed } = status.pending
  const page = signInPage(verifyUrl)
  // The link is always there to copy: a desk reached over a remote session may open the page where nobody is looking.
  // When the desk knows no browser opened, copying it is the way on, so it leads.
  const copy = page && <CopyButton caption="Copy link" action={openFailed ? 'primary' : 'secondary'} text={verifyUrl} label="Copy link to the sign-in page"
    onError={() => setCopyFailed(true)} onCopiedChange={copied => { if (copied) setCopyFailed(false) }} />
  const reopen = <BannerAction variant={openFailed && page ? 'secondary' : 'primary'} size="sm" disabled={busy} onClick={() => void run(() => store.openHarnessDeskSignIn())}>{openFailed ? 'Try again' : 'Open the page again'}</BannerAction>
  const cancel = <BannerAction variant="secondary" size="sm" disabled={busy} onClick={() => void run(() => store.cancelHarnessDeskSignIn())}>Cancel</BannerAction>
  const shownError = copyFailed ? 'The link could not be copied. Type the address instead.' : error || status.error
  return <NoticeHost size="compact"><Banner title={openFailed ? 'Couldn’t open a browser' : 'Finish in your browser'} icon={<Spinner />} role="status" measure="container" layout="stack"
    actions={openFailed ? <>{copy}{reopen}{cancel}</> : <>{reopen}{copy}{cancel}</>}>
    {openFailed
      ? <>{page ? <>Open <CodeText>{page}</CodeText> on another device and sign in.</> : 'Open the sign-in page on another device.'} Match this code: <CodeText>{userCode}</CodeText>.</>
      : <>Sign in {page ? <>at <CodeText>{page}</CodeText></> : 'using your browser'}. Match this code: <CodeText>{userCode}</CodeText>.</>}
    {shownError && <ActionError>{shownError}</ActionError>}
  </Banner></NoticeHost>
}

export const useHarnessDeskSignOutConfirmation = (status: HarnessDeskAccountStatus | null) => {
  const owner = status?.status === 'signedIn'
    ? status.signInGeneration ?? JSON.stringify(status.account?.id ?? status.account?.email ?? status.account?.name ?? null) : null
  const [asked, setAsked] = useState<string | null>(null)
  if (asked !== null && asked !== owner) setAsked(null)
  return {
    open: asked !== null && asked === owner,
    show: () => setAsked(owner),
    close: () => setAsked(current => current === asked ? null : current),
  }
}

export const HarnessDeskSignOut = ({ onClose }: { onClose: () => void }) => {
  const store = useStore()
  const { harnessDeskAccount: status } = useSnapshot()
  const { busy, error, run } = useHarnessDeskAccountAction()
  // Sign-out always finishes here; when the account cannot be reached, the desk stays listed on it.
  const unreachable = !!status?.error
  return <ConfirmDialog title="Sign out of HarnessDesk?" confirmLabel="Sign out" cancelLabel="Keep signed in" tone="destructive"
    busy={busy} onCancel={onClose} onConfirm={() => void run(() => store.signOutOfHarnessDesk()).then(done => { if (done) onClose() })}>
    This desk will no longer be reachable through your HarnessDesk account. Your agent accounts stay signed in.
    {unreachable && <Note>Your account is unavailable right now. If HarnessDesk can’t reach it, this desk still signs out and stays listed on your account until you remove it from another device.</Note>}
    {error && <ActionError>{error}</ActionError>}
  </ConfirmDialog>
}

const HarnessDeskDeleteAccount = ({ expected, name, onClose }: { expected: HostParams<'account/delete'>; name: string | null; onClose: () => void }) => {
  const store = useStore()
  const { busy, error, run } = useHarnessDeskAccountAction()
  return <ConfirmDialog title="Delete your HarnessDesk account?" confirmLabel="Delete account" cancelLabel="Keep account" tone="destructive"
    busy={busy} onCancel={() => { if (!busy) onClose() }} onConfirm={() => void run(() => store.deleteHarnessDeskAccount(expected)).then(done => { if (done) onClose() })}>
    This removes the account{name ? <> for <span className="wrap-anywhere">{name}</span></> : null} and unlinks every desk and phone. Agents and local work on this Mac are not affected. This cannot be undone.
    {error && <ActionError>{error}</ActionError>}
  </ConfirmDialog>
}

/** Said by every row that needs the account's connection when the account offers none, with the way to ask it again. */
export const ACCOUNT_OFFERS_NO_CONNECTION = 'Your account offers no connection right now; turn Reachable from your phone off and on to ask again.'

/** The desk's relay socket, beside Reachable from your phone. Off draws nothing: the switch already says so. */
const RELAY_CHIPS: Readonly<Record<Exclude<PhoneRelayState, 'off'>, { readonly word: string; readonly warn: boolean; readonly title?: string }>> = {
  connected: { word: 'Connected', warn: false },
  connecting: { word: 'Connecting…', warn: false },
  unreachable: { word: 'Can’t reach HarnessDesk', warn: true, title: 'HarnessDesk keeps trying. Phones on this network still connect.' },
  replaced: { word: 'In use elsewhere', warn: true, title: 'Another copy of this desk took over. Turn this off and on to take it back.' },
  refused: { word: 'Refused', warn: true, title: 'Your account did not let this desk in. Sign out and sign in again.' },
  // The reason and the way out are the row's own description, so the chip has nothing to add on hover.
  unavailable: { word: 'Not available', warn: true },
}
const RelayChip = ({ state }: { state: PhoneRelayState }) => {
  if (state === 'off') return null
  const chip = RELAY_CHIPS[state]
  return <Chip tone={chip.warn ? 'warning' : 'neutral'} {...(chip.title ? { title: chip.title } : {})}>{chip.word}</Chip>
}

/** Account owns identity and desk lifecycle; Mobile owns phone access. */
export const HarnessDeskAccountSection = () => {
  const store = useStore()
  const { harnessDeskAccount: status, sidebarCollapsed, hideAccountAddresses: hide } = useSnapshot()
  const { busy, error, run } = useHarnessDeskAccountAction()
  const signOut = useHarnessDeskSignOutConfirmation(status)
  const [recovering, setRecovering] = useState(false)
  const [deleting, setDeleting] = useState<HostParams<'account/delete'> | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const owner = status?.status === 'signedIn' ? status.account?.id ?? status.account?.email ?? status.account?.name ?? 'signed-in-account' : null
  if (editing !== null && editing !== owner) setEditing(null)
  const signedIn = status?.status === 'signedIn'
  const account = status?.account
  const accountId = account?.id
  const signInGeneration = status?.signInGeneration
  const deleteTarget = signedIn && signInGeneration
    ? { signInGeneration, ...(accountId && accountId.trim() ? { accountId } : {}) } : null
  const stillConfirmed = deleting !== null && deleteTarget !== null && deleting.signInGeneration === deleteTarget.signInGeneration
  if (deleting !== null && !stillConfirmed) setDeleting(null)
  // An account with no name is shown by its address, once: the address is the title, not the title and its line too,
  // and Display name says no name is set rather than repeating the address as one.
  const shown = shownDeskName(account, hide)
  const unnamed = !shown || (!!account?.email && shown === account.email)
  const problem = error || (status?.status === 'pending' ? undefined : status?.error)
  return <>
    <Rows><Row kind="record" face={<PersonFace pictureDataUrl={signedIn ? account?.pictureDataUrl : null} />} title={signedIn ? shown || 'HarnessDesk account' : 'Sign in to HarnessDesk'}
      desc={signedIn ? (hide || shown === account?.email ? undefined : account?.email) : 'Open this desk from your phone.'} control={signedIn
        ? <Button variant="outline" onClick={signOut.show}>Sign out…</Button>
        : status?.recoverableStorage ? undefined : <Button disabled={busy || status?.status === 'pending'} onClick={() => void run(() => store.signInToHarnessDesk())}>Sign in…</Button>} /></Rows>
    {sidebarCollapsed && <HarnessDeskSignInPending />}
    {problem && <ActionError>{problem === ACCOUNT_SIGN_IN_LOST ? ACCOUNT_SIGN_IN_LOST_HERE : problem}</ActionError>}
    {status?.status === 'signedOut' && status.recoverableStorage && <Rows><Row title="Saved account file" desc="The unreadable file will be renamed and kept on this computer." control={<Button variant="outline" disabled={busy} onClick={() => setRecovering(true)}>Set aside and sign in…</Button>} /></Rows>}
    {recovering && <ConfirmDialog title="Set aside the saved account file?" confirmLabel="Set aside and sign in" cancelLabel="Cancel" busy={busy} onCancel={() => setRecovering(false)} onConfirm={() => void run(async () => { await store.recoverHarnessDeskStorage(); await store.signInToHarnessDesk() }).then(done => { if (done) setRecovering(false) })}>The unreadable file will be renamed and kept on this computer. You can then sign in again.{error && <ActionError>{error}</ActionError>}</ConfirmDialog>}
    {signedIn && <Rows><Row title="Display name" control={<><RowValue>{unnamed ? 'Not set' : shown}</RowValue><Button variant="outline" onClick={() => setEditing(owner)}>Edit</Button></>} /></Rows>}
    <Section title="Mobile"><Rows><Row mark={<MobileIcon size={16} />} title="Connect your phone" control={<Button variant="outline"
      onClick={() => store.openDestination({ kind: 'settings', route: { kind: 'section', section: 'phone', focus: null } })}>Mobile settings</Button>} /></Rows></Section>
    {signedIn && <><SectionHead level="label" name="HarnessDesk account" />
      <Rows><Row title="Delete account" tooltip={deleteTarget ? undefined : 'HarnessDesk could not identify this sign-in.'}
        control={<Button variant="destructive" disabled={busy || !deleteTarget}
          onClick={() => setDeleting(deleteTarget)}>Delete account…</Button>} /></Rows></>}
    {signOut.open && <HarnessDeskSignOut onClose={signOut.close} />}
    {stillConfirmed && <HarnessDeskDeleteAccount expected={deleting.accountId === undefined ? deleteTarget : deleting} name={hide ? shown : account?.email ?? shown}
      onClose={() => setDeleting(current => current === deleting ? null : current)} />}
    {editing !== null && editing === owner && signedIn && <AccountNameEditor key={account?.id ?? account?.email} onClose={() => setEditing(current => current === owner ? null : current)} />}


  </>
}

/** Explicit account edit: a rejected save keeps the draft and the committed identity. */
const AccountNameEditor = ({ onClose }: { readonly onClose: () => void }) => {
  const store = useStore()
  const { harnessDeskAccount: status } = useSnapshot()
  const [draft, setDraft] = useState(status?.account?.nickname ?? '')
  const { busy, error, run } = useHarnessDeskAccountAction()
  const save = () => void run(() => store.updateHarnessDeskProfile(draft.trim() || null)).then(done => { if (done) onClose() })
  return <Dialog title="Edit display name" onClose={() => { if (!busy) onClose() }} footer={<>
    <Button disabled={busy} onClick={save}>Save</Button>
    <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
  </>}>
    <Input aria-label="Display name" maxLength={80} value={draft} placeholder={status?.account?.name ?? 'Display name'} onChange={event => setDraft(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) { event.preventDefault(); save() } }} />
    <Note>Leave empty to use your original account name.</Note>
    {error && <ActionError>{error}</ActionError>}
  </Dialog>
}

/** The local desk can be renamed before an account is linked. */
export const HarnessDeskNameSection = () => {
  const store = useStore()
  const { harnessDeskAccount: status } = useSnapshot()
  const [renaming, setRenaming] = useState(false)
  return <Section title="This desk"><Rows><Row title="Name" desc="How your phone lists this desk" control={<><RowValue>{status?.desk.name ?? 'HarnessDesk'}</RowValue><RowAction onClick={() => setRenaming(true)}>Rename</RowAction></>} /></Rows>
    {renaming && <DeskNameEditor name={status?.desk.name ?? 'HarnessDesk'} save={name => store.renameHarnessDesk(name)} onClose={() => setRenaming(false)} />}
  </Section>
}

const DeskNameEditor = ({ name, save, onClose }: { readonly name: string; readonly save: (name: string) => Promise<void>; readonly onClose: () => void }) => {
  const [draft, setDraft] = useState(name)
  const { busy, error, run } = useHarnessDeskAccountAction()
  const commit = () => { if (draft.trim()) void run(() => save(draft.trim())).then(done => { if (done) onClose() }) }
  return <Dialog title="Rename this desk" onClose={() => { if (!busy) onClose() }} footer={<>
    <Button disabled={busy || !draft.trim()} onClick={commit}>Rename</Button>
    <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
  </>}><Input aria-label="Desk name" value={draft} maxLength={80} onChange={event => setDraft(event.target.value)}
    onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) { event.preventDefault(); commit() } }} />{error && <ActionError>{error}</ActionError>}</Dialog>
}

/** Mobile owns nearby pairing and account relay access through the existing host service. */
export const HarnessDeskMobileSection = () => {
  const store = useStore(), { harnessDeskAccount: status, phoneLink, features } = useSnapshot()
  const { busy, error, run } = useHarnessDeskAccountAction()
  const [unlink, setUnlink] = useState<{ deviceId: string; name: string; kind: LinkedKind } | null>(null)
  const relay = useSyncExternalStore(store.phone.subscribe, () => store.phone.state.relay)
  if (status?.status !== 'signedIn') return <Section title="Away from this network"><Rows><Row title="Sign in to HarnessDesk"
    desc="Use your account to reach this desk from another network."
    control={<Button variant="outline" onClick={() => store.openDestination({ kind: 'settings', route: { kind: 'section', section: 'profile', focus: null } })}>Account settings</Button>} /></Rows></Section>
  return <>
    <Section title="Away from this network"><Rows>
      <Row title="Reachable from your phone" titleChip={status.desk.reachable && phoneLink ? <RelayChip state={relay} /> : undefined}
        desc={status.desk.reachable && phoneLink && relay === 'unavailable'
          ? ACCOUNT_OFFERS_NO_CONNECTION
          : 'Your phones reach this desk through your account when they are away from its network. Messages stay encrypted end to end.'}
        control={<Switch aria-label="Reachable from your phone" checked={status.desk.reachable} disabled={busy}
          onCheckedChange={reachable => void run(() => store.setHarnessDeskReachable(reachable))} />} />
    </Rows>
      {!phoneLink && <Note>{features?.problem
        ? 'Mobile is stopped until feature settings are repaired. Your saved reachability choice is kept.'
        : 'Turn on Mobile to make this desk reachable. Your saved reachability choice is kept.'}</Note>}
    </Section>
    {/* The account links phones, browsers and assistants alike. While the list holds only phones it reads as it always has; once
        it holds anything else it is a list of devices, and each row says in a word what it is. A device this computer
        has no record of is a device: never called a phone. */}
    <Section title={linkedTitle(status.phones)}><Rows>{status.phones.map(phone => { const kind = linkedKind(phone); return <Row key={phone.deviceId} mark={LINKED_MARK[kind]} title={phone.name}
      titleChip={onlyPhones(status.phones) ? undefined : <Chip tone="neutral">{LINKED_WORD[kind]}</Chip>}
      desc={phone.lastSeenAt === null ? 'Last seen unavailable' : `Last seen ${formatAge(phone.lastSeenAt * 1000, Date.now())}`}
      control={<Button variant="outline" disabled={busy} onClick={() => setUnlink({ deviceId: phone.deviceId, name: phone.name, kind })}>Unlink</Button>} /> })}</Rows>
      {status.phones.length === 0 && <Note>No phones linked yet.</Note>}
      <Note>Sign in on your phone with the same account to add another.</Note>
    </Section>
    {error && <ActionError>{error}</ActionError>}
    {unlink && <ConfirmDialog title={`Unlink ${unlink.name}?`} confirmLabel="Unlink" cancelLabel="Keep linked" tone="destructive" busy={busy}
      onCancel={() => setUnlink(null)} onConfirm={() => void run(() => store.unlinkHarnessDeskPhone(unlink.deviceId)).then(done => { if (done) setUnlink(null) })}>
      This {unlink.kind} will lose access to this desk.{error && <ActionError>{error}</ActionError>}
    </ConfirmDialog>}
  </>
}
