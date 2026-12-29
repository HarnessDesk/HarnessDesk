/**
 * What one message box holds and has not sent. A window's own storage goes with the window, so the desk keeps it over
 * a quit. The desk reads nothing in it: it is what a window wrote, and only a window gets it back.
 */
export interface UnsentMessage {
  /** Which box, by the window's own name for it: a conversation, a project's New session, the Lead, a Team, New Team. */
  readonly key: string
  readonly draft: Readonly<Record<string, unknown>>
}
