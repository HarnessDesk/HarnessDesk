import type { PaneId } from '../state/layout'

/** What ⌘W reaches in the store; a narrow shape so the rule is tested without a window. */
export interface CloseFocusedStore {
  getSnapshot(): { readonly adjacentSession: unknown; readonly layout: { readonly focused: PaneId } }
  closeAdjacentSession(): void
  closeWorkToolTab(): void
  closePane(paneId: PaneId): void
}

/**
 * ⌘W closes what the keyboard is in. Focus inside the right panel — a
 * terminal, the browser, a file — closes that panel's open tab; closing the
 * conversation beside it would take away the thing the person was not
 * pointing at. Anywhere else, the focused pane closes, which for a
 * conversation never stops its turn (`AppStore.closePane`).
 */
export const closeFocused = (store: CloseFocusedStore, active: Element | null): 'adjacent' | 'tool' | 'pane' => {
  const frame = active?.closest('[data-fixed-tool-frame]')
  if (frame && !active?.closest('[inert]')) {
    if (store.getSnapshot().adjacentSession) {
      store.closeAdjacentSession()
      return 'adjacent'
    }
    store.closeWorkToolTab()
    return 'tool'
  }
  store.closePane(store.getSnapshot().layout.focused)
  return 'pane'
}
