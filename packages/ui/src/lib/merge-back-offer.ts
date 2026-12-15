import type { SessionKey } from '@harnessdesk/protocol'

/**
 * The step a conversation's merge-back notice is offering now, so ⌘K can
 * reach it by name.
 *
 * The notice reads the worktree's state itself and holds it in its own
 * component, so the palette had no command for the visible "Commit and merge
 * into main" (M20). The notice puts its primary step here while it shows it,
 * and takes it away when it stops; the palette offers whatever is here for the
 * conversation in front, and running it is the same as pressing the button.
 */
export interface MergeBackOffer {
  readonly label: string
  readonly title?: string
  readonly run: () => void
}

const offers = new Map<SessionKey, MergeBackOffer>()

/** The notice's own record of its step; null takes it away. */
export const offerMergeBack = (key: SessionKey, offer: MergeBackOffer | null): void => {
  if (offer) offers.set(key, offer)
  else offers.delete(key)
}

/** The step the notice over `key` is offering, or null when none is showing. */
export const mergeBackOffer = (key: SessionKey | null): MergeBackOffer | null =>
  key ? offers.get(key) ?? null : null
