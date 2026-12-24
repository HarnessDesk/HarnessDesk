import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { StoreProvider } from '../state/context'
import { emptySnapshot, type AppStore } from '../state/store'
import { GeneralSection } from './SettingsYou'

it('says which credentials HarnessDesk does keep', () => {
  // A runtime's sign-in is its own; a pasted key goes into HarnessDesk's store.
  const snapshot = { ...emptySnapshot(), credentialProtection: 'macOS Keychain' }
  const markup = renderToStaticMarkup(<StoreProvider store={{ getSnapshot: () => snapshot, subscribe: () => () => {} } as unknown as AppStore}><GeneralSection rows={null} /></StoreProvider>)
  expect(markup).toContain('A key you paste is kept by HarnessDesk on this Mac, under macOS Keychain.')
  expect(markup).not.toContain('never keeps a copy')
})

it('describes local data without claiming a fixed home folder', () => {
 const markup=renderToStaticMarkup(<StoreProvider store={{getSnapshot: emptySnapshot, subscribe: () => () => {}} as unknown as AppStore}><GeneralSection rows={null}/></StoreProvider>)
 expect(markup).toContain('preferences, conversations and work records on this Mac')
 expect(markup).not.toContain('~/.harnessdesk')
})
