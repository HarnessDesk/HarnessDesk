import { useEffect, useState, useSyncExternalStore } from 'react'

import type { PhoneLinkState, PhonePairing } from '@harnessdesk/protocol'

import { Banner, Button, CopyButton, Dialog, Field, FormStack, InlineParts, Input, Row, Text } from '../design'
import { useStore } from '../state/context'
import { ACCOUNT_OFFERS_NO_CONNECTION } from './HarnessDeskAccount'
import { expiresIn, SYSTEM_CLOCK, type PairingClock } from './PhoneSettings'
import { useAction } from './use-action'

const CONNECT = 'Connect an assistant'
export const CONNECT_DESC = 'For one you use on the web or in an app of its own. It connects through your HarnessDesk account.'
/** An assistant elsewhere has no way in but the account's relay, which Settings › Mobile turns on. Each says what is missing. */
export const CONNECT_NEEDS_BOTH = 'To connect one through your account, turn on Mobile and Reachable from your phone.'
export const CONNECT_NEEDS_MOBILE = 'To connect one through your account, turn on Mobile.'
export const CONNECT_NEEDS_REACHABLE = 'To connect one through your account, turn on Reachable from your phone.'
export const CONNECT_STOPPED = 'An assistant reaches this computer through your HarnessDesk account, and that connection is stopped on this computer.'

/**
 * Why no code can be made now, or null when one can: both switches on and one of the three relay states the desk makes
 * one in. The switches are read first, since one turned off is told before the relay has stopped for it.
 */
const notReady = ({ enabled, relay }: PhoneLinkState, reachable: boolean): string | null =>
  !enabled ? (reachable ? CONNECT_NEEDS_MOBILE : CONNECT_NEEDS_BOTH)
    : !reachable ? CONNECT_NEEDS_REACHABLE
      : relay === 'connecting' || relay === 'connected' || relay === 'unreachable' ? null
        : relay === 'unavailable' ? ACCOUNT_OFFERS_NO_CONNECTION : CONNECT_STOPPED

/** Whether the account service makes a code for an assistant, which it says itself. Until it does, nothing here names one. */
export const useAssistantsElsewhere = (): boolean => {
  const store = useStore()
  return useSyncExternalStore(store.subscribe, () => store.getSnapshot().harnessDeskAccount?.assistants === true)
}

/**
 * Settings › Permissions › Assistants › Connect an assistant. The code says what may use it: a phone or a browser that
 * reads this one is turned away, and an assistant is turned away by theirs. Using it lets nothing in; it brings up the
 * same question every assistant is asked with, which takes this dialog's place.
 */
export const ConnectAssistantRow = (props: { readonly clock?: PairingClock }) => useAssistantsElsewhere() ? <OfferedRow {...props} /> : null

const OfferedRow = (props: { readonly clock?: PairingClock }) => {
  const store = useStore()
  const link = useSyncExternalStore(store.phone.subscribe, () => store.phone.state)
  const reachable = useSyncExternalStore(store.subscribe, () => store.getSnapshot().harnessDeskAccount?.desk.reachable === true)
  const missing = notReady(link, reachable)
  return missing === null ? <ReadyRow link={link} {...props} /> : <Row title={CONNECT} desc={missing} control={
    <Button variant="outline" onClick={() => store.openDestination({ kind: 'settings', route: { kind: 'section', section: 'phone', focus: null } })}>Mobile settings</Button>} />
}

/**
 * The row while a code can be made. The code and what was said about it live here, so both go when the account stops
 * offering one or the way in is turned off, which ends every code made before it. What comes back begins with neither.
 */
const ReadyRow = ({ link, clock = SYSTEM_CLOCK }: { readonly link: PhoneLinkState; readonly clock?: PairingClock }) => {
  const store = useStore()
  const { busy, error, run } = useAction()
  const [pairing, setPairing] = useState<PhonePairing | null>(null)
  const make = () => void run(async () => setPairing(await store.phone.pairing('assistant')))
  const open = pairing !== null && !link.usedCodes.includes(pairing.id)
  return <>
    <Row title={CONNECT} desc={error && !open ? <span role="alert"><Text role="meta" tone="warning">{error}</Text></span> : CONNECT_DESC}
      control={<Button variant="outline" disabled={busy} onClick={make}>Connect</Button>} />
    {open && <ConnectDialog pairing={pairing} replaced={link.replacedCodes.includes(pairing.id) && !busy} busy={busy} error={error} clock={clock}
      onNew={make} onClose={() => setPairing(null)} />}
  </>
}

const ConnectDialog = ({ pairing, replaced, busy, error, clock, onNew, onClose }: {
  readonly pairing: PhonePairing
  /** A newer code was made since, here or on another page. */
  readonly replaced: boolean
  readonly busy: boolean
  readonly error: string | null
  readonly clock: PairingClock
  readonly onNew: () => void
  readonly onClose: () => void
}) => {
  const store = useStore()
  const [now, setNow] = useState(clock.now)
  useEffect(() => { setNow(clock.now()); return clock.every(1000, () => setNow(clock.now())) }, [clock, pairing])
  const gone = replaced ? 'A newer code replaced this one.' : now >= pairing.expiresAt ? 'This code expired.' : null
  return <Dialog title={CONNECT} onClose={onClose} footer={gone
    ? <><Button variant="secondary" onClick={onClose}>Close</Button><Button variant="default" disabled={busy} onClick={onNew}>New code</Button></>
    : <Button variant="default" onClick={onClose}>Close</Button>}>
    <FormStack>
      <Text as="p" role="prose">Add HarnessDesk in the assistant. On the HarnessDesk page it opens, sign in to your account and paste this code. Then allow the assistant here.</Text>
      {gone ? <Text as="p" role="prose">{gone}</Text>
        // Some 500 characters nobody reads: one line of it, whole when it is selected, and the button that takes it.
        : <Field label="Pairing code" hint={`Works once. Expires in ${expiresIn(pairing.expiresAt - now)}.`}>{control => <InlineParts wrap={false}>
          <Input {...control} variant="code" readOnly value={pairing.url} onFocus={event => event.currentTarget.select()} />
          <CopyButton text={pairing.url} label="Copy the pairing code" caption="Copy code" onError={() => store.notice('warning', 'Could not copy to the clipboard.')} />
        </InlineParts>}</Field>}
      {error && <Banner role="alert" tone="warning">{error}</Banner>}
    </FormStack>
  </Dialog>
}
