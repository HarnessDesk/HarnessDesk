/** What the host says when this build has no system folder dialog to show. */
const NO_NATIVE_PICKER = 'A native directory picker is not available in this build.'

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

/**
 * One way to choose a folder per build: the desktop app uses the system
 * dialog, as Claude Code and Codex do; the browser build, which has none,
 * gets the in-app picker. The picker is also the fallback when the system
 * dialog is unavailable, so no entry point can dead-end.
 *
 * Only then. A folder chosen in the system dialog that then would not open
 * is a refusal of that folder, and is said as one: falling back to the
 * in-app listing there showed a second, different dialog at the home folder,
 * as if the first choice had never been made.
 */
export const chooseFolderWith = async ({ desktop, pick, browse, refuse }: {
  readonly desktop: boolean
  /** The system dialog; true when a folder opened, false when cancelled. */
  readonly pick: () => Promise<boolean>
  /** The in-app picker. */
  readonly browse: () => Promise<boolean>
  readonly refuse: (message: string) => void
}): Promise<boolean> => {
  if (!desktop) return browse()
  try {
    return await pick()
  } catch (error) {
    const message = messageOf(error)
    if (message.includes(NO_NATIVE_PICKER)) return browse()
    refuse(message)
    return false
  }
}
