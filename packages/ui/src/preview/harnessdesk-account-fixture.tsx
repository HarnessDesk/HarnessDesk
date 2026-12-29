import { useEffect, useMemo } from 'react'
import { phoneAlertsOf, type HarnessDeskAccountStatus, type PhoneDeviceView } from '@harnessdesk/protocol'
import { StoreProvider, useStore } from '../state/context'
import { App } from '../app/App'
import { previewStore } from './harness'
import { frameDestinationStore } from './frame-destination-store'

/**
 * Settings › Mobile › This computer's apps, one scene per state: `off`, `permissions` (Screen Recording missing),
 * `macos`, `ready` (two phones, one allowed), `ready-empty` (no phone paired) and `session` (a phone using Safari).
 */
const phoneScreenScene = (store: ReturnType<typeof previewStore>, scene: string) => {
  const now = Date.now()
  const devices: PhoneDeviceView[] = scene === 'ready-empty' ? [] : [
    { id: 'AAAAAAAAAAAAAAAAAAAAAA', name: 'Jane’s iPhone', tiers: ['read', 'run', 'answer', 'screen'], createdAt: now - 86_400_000, lastSeenAt: now, route: 'nearby', alerts: phoneAlertsOf('not-allowed') },
    { id: 'BBBBBBBBBBBBBBBBBBBBBB', name: 'Jane’s iPad', tiers: ['read', 'run', 'answer'], createdAt: now - 3 * 86_400_000, lastSeenAt: now - 7_200_000, route: null, alerts: phoneAlertsOf(null) },
  ]
  store.phone.changed({ method: 'phone/changed', params: { enabled: true, deskName: 'Studio', deskId: 'preview-desk', port: 4455, relay: 'off', devices, pending: [], usedCodes: [], replacedCodes: [], refusals: [], refusalsMore: 0 } })
  const granted = { screenRecording: true, accessibility: true }
  store.screenState = scene === 'off' ? { enabled: false, available: false, reason: 'off', permissions: granted, session: null }
    : scene === 'permissions' ? { enabled: true, available: false, reason: 'permissions', permissions: { screenRecording: false, accessibility: true }, session: null }
      : scene === 'macos' ? { enabled: true, available: false, reason: 'macos', permissions: { screenRecording: false, accessibility: false }, session: null }
        : { enabled: true, available: true, permissions: granted,
          session: scene === 'session' ? { device: 'AAAAAAAAAAAAAAAAAAAAAA', deviceName: 'Jane’s iPhone', app: 'Safari', title: 'Sign in – Example' } : null }
}

/** Every identity and phone here is synthetic; this preview never opens a real sign-in page. */
export const HarnessDeskAccountPreview = () => {
  const fixture = useStore()
  const params = new URLSearchParams(window.location.search)
  const stage = params.get('desk-account')
  const store = useMemo(() => {
    // `pending-no-browser`: the desk could not open the page, so the card leads with its link.
    const pending = stage === 'pending' || stage === 'pending-staging' || stage === 'pending-no-browser'
    const status: HarnessDeskAccountStatus = {
      status: pending ? 'pending' : stage === 'signed-out' || stage === 'settings-unreadable' ? 'signedOut' : 'signedIn',
      desk: { name: 'Work Mac', reachable: true },
      // `linked=mixed`: a phone and a browser, as the list reads once a browser is paired. `linked=unknown` adds a
      // device this computer has no record of, which carries no kind.
      phones: stage === 'signed-out' || stage === 'settings-unreadable' || pending ? [] : [
        { deviceId: 'AAAAAAAAAAAAAAAAAAAAAA', name: 'iPhone', kind: 'phone', lastSeenAt: Math.floor(Date.now() / 1000) - 120 },
        ...(params.get('linked') === 'mixed' || params.get('linked') === 'unknown' ? [{ deviceId: 'BBBBBBBBBBBBBBBBBBBBBB', name: 'Jane Doe’s browser', kind: 'browser' as const, lastSeenAt: Math.floor(Date.now() / 1000) - 3600 }] : []),
        ...(params.get('linked') === 'unknown' ? [{ deviceId: 'CCCCCCCCCCCCCCCCCCCCCC', name: 'Jane Doe’s old phone', lastSeenAt: null }] : []),
      ],
      ...(pending ? { pending: { userCode: 'ABCD-EFGH', verifyUrl: `https://${stage === 'pending-staging' ? 'staging.example.com' : 'app.harnessdesk.app'}/link#code=ABCD-EFGH`, expiresAt: Math.floor(Date.now() / 1000) + 600, ...(stage === 'pending-no-browser' ? { openFailed: true } : {}) } }
        : stage === 'signed-out' || stage === 'settings-unreadable' ? {} : { signInGeneration: 'preview-sign-in', account: { id: 'jane', name: 'Jane Doe', nickname: 'Jane at work', email: 'jane@example.com', pictureUrl: null } }),
      ...(stage === 'settings-unreadable' ? { held: true as const, recoverableStorage: true as const, error: 'This sign-in can no longer be read. Open Settings › Account to sign in again. The old file is kept.' } : {}),
      ...(stage === 'settings-offline' ? { error: 'Your account is unavailable. Retrying when connected.' } : {}),
    }
    const mobile = params.get('feature-mobile')
    const screen = params.get('phone-screen')
    const features = mobile === 'problem' ? { lead: true, mobile: true, problem: { kind: 'preferences' as const, message: 'The saved feature settings need repair.' } } : mobile === 'off' ? { lead: false, mobile: false }
      : screen ? { lead: false, mobile: true } : fixture.getSnapshot().features
    const base = previewStore({ ...fixture.getSnapshot(), harnessDeskAccount: status, features, phoneLink: features?.mobile === true && !features.problem, leadAvailable: features?.lead === true && !features.problem,
      theme: params.get('theme') === 'dark' ? 'dark' : 'light' })
    // The page's store asks the fixture for the phone link and the screen state, so the scene is the fixture's.
    if (screen) phoneScreenScene(base, screen)
    const next = frameDestinationStore(base)
    // Keep every deletion scenario in this synthetic account preview.
    const request = next.transport.request.bind(next.transport)
    next.transport.request = (async (method, args) => {
      if (method === 'account/delete') {
        if (stage === 'settings-delete-offline') throw Object.assign(new Error("Can't reach HarnessDesk. Try again when you're online."), { code: 'accountCloudUnreachable' })
        return { status: 'signedOut', desk: { ...status.desk, reachable: false }, phones: [] }
      }
      return request(method, args)
    }) as typeof next.transport.request
    if (stage?.startsWith('settings') || stage === 'signed-out') next.openDestination({ kind: 'settings', route: { kind: 'section', section: params.get('account-section') === 'mobile' ? 'phone' : params.get('account-section') === 'general' ? 'general' : params.get('account-section') === 'appearance' ? 'appearance' : 'profile', focus: null } })
    if (stage === 'settings-save-failed') next.updateHarnessDeskProfile = async () => { throw new Error('Could not save your display name. Try again.') }
    if (stage === 'settings-rename-failed') next.renameHarnessDesk = async () => { throw new Error('Could not rename this desk. Try again.') }
    return next
  }, [fixture, stage])
  useEffect(() => {
    Object.assign(window, { __hdIdentity: store })
    const resize = () => store.setWindowSize(window.innerWidth, window.innerHeight)
    resize()
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [store])
  return <StoreProvider store={store}><div className="h-screen"><App /></div></StoreProvider>
}
