import type { GrantView, SessionSettings } from '@harnessdesk/protocol'

/** Settings with the host's grant laid over them, and nobody else's: an agent or a window cannot set or drop it. */
export const grantedSettings = (settings: SessionSettings, view: GrantView | null): SessionSettings => {
  if (view === null || (view.grant === null && !view.pending)) {
    if (settings.grant === undefined) return settings
    const { grant: _theirs, ...rest } = settings
    return rest
  }
  return settings.grant === view ? settings : { ...settings, grant: view }
}
