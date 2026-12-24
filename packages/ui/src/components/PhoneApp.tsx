import { Chip, CopyButton, Row, Rows } from '../design'
import { useStore } from '../state/context'

/**
 * Where a person gets the phone app, and the only place this address is written. It is a page of ours, not a store
 * link: what it says can change, on the day the app is in the App Store, without a new HarnessDesk.
 */
export const PHONE_APP_URL = 'https://harnessdesk.app/phone'

/**
 * The step before pairing. It stands with Mobile off as well as on: the app has to be on the phone before a pairing
 * code, which lasts ten minutes, is any use. The address is short and on the row, so it can be typed on the phone.
 */
export const PhoneAppRow = () => {
  const store = useStore()
  return <Rows><Row title="Get the phone app" titleChip={<Chip tone="neutral">In testing</Chip>}
    desc={`It is not in the App Store yet. Open ${PHONE_APP_URL.replace('https://', '')} on your phone to see when it is.`}
    control={<CopyButton text={PHONE_APP_URL} label="Copy the link to the phone app" caption="Copy link"
      onError={() => store.notice('warning', 'Could not copy to the clipboard.')} />} /></Rows>
}
