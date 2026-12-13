import type { GrantView, RuntimeId, Session, SessionId, SessionSettings } from '@harnessdesk/protocol'

/**
 * What a window is told of a conversation the host has no folder for, and what a set that names a folder is refused with: every limit a
 * person sets is a list of folders it may change, and there is none to choose from. It says how to have one.
 */
export const NO_WORK_FOLDER = 'This desk did not open this conversation in a folder, so it has no folder to limit it to. Start a new conversation in a project folder to limit it.'

/** Settings with the host's grant laid over them, and nobody else's: an agent or a window cannot set or drop it. */
export const grantedSettings = (settings: SessionSettings, view: GrantView | null): SessionSettings => {
  if (view === null || (view.grant === null && !view.pending)) {
    if (settings.grant === undefined) return settings
    const { grant: _theirs, ...rest } = settings
    return rest
  }
  return settings.grant === view ? settings : { ...settings, grant: view }
}

/** A conversation as a window is given it: its settings with the host's grant laid over them, as `grantedSettings` does each event's. */
export const grantedSession = <T extends Pick<Session, 'runtime' | 'id' | 'settings'>>(
  session: T,
  viewOf: (at: { readonly runtime: RuntimeId; readonly sessionId: SessionId }) => GrantView | null,
): T => {
  if (!session.settings) return session
  const settings = grantedSettings(session.settings, viewOf({ runtime: session.runtime, sessionId: session.id }))
  return settings === session.settings ? session : { ...session, settings }
}
