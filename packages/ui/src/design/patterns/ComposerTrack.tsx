import type { ReactNode } from 'react'

import styles from './ComposerTrack.module.css'
import { Text } from './Settings'

export type ComposerTrackName =
  | 'add'
  | 'work-in'
  | 'agent'
  | 'permissions'
  | 'mode'
  | 'extension'
  | 'more'
  | 'context'
  | 'model'
  | 'send'

const wideTrackClass: Record<ComposerTrackName, string> = {
  add: styles.trackAdd!,
  'work-in': styles.trackWorkIn!,
  agent: styles.trackAgent!,
  permissions: styles.trackPermissions!,
  mode: styles.trackMode!,
  extension: styles.trackExtension!,
  more: styles.trackMore!,
  context: styles.trackContext!,
  model: styles.trackModel!,
  send: styles.trackSend!,
}

const foldedTrackClass: Partial<Record<ComposerTrackName, string>> = {
  'work-in': styles.trackWorkInFolded!,
  agent: styles.trackAgentFolded!,
  permissions: styles.trackPermissionsFolded!,
  mode: styles.trackModeFolded!,
  more: styles.trackMoreFolded!,
  model: styles.trackModelFolded!,
}

const tightTrackClass: Partial<Record<ComposerTrackName, string>> = {
  'work-in': styles.trackWorkInTight!,
  agent: styles.trackAgentTight!,
  permissions: styles.trackPermissionsTight!,
  mode: styles.trackModeTight!,
  more: styles.trackMoreTight!,
  model: styles.trackModelTight!,
}

/**
 * A token-sized position in the composer toolbar. Drafts keep their folder
 * picker here, beside worktree choices, on the row's common centre line.
 * No folder choice adds a row or changes the text well's height; folder
 * names may shorten, and their full paths stay in titles.
 */
export const ComposerTrack = ({
  name,
  folded = false,
  tight = false,
  contentSized = false,
  fitted = false,
  roomy = false,
  shrinkable = false,
  countTurnActions = false,
  children,
}: {
  name: ComposerTrackName
  folded?: boolean
  tight?: boolean
  contentSized?: boolean
  /** A content-sized model or agent gives up the spare room it keeps for longer names. */
  fitted?: boolean
  /** A content-sized value with no fixed most: it gives up its words only when the row has no room left. */
  roomy?: boolean
  shrinkable?: boolean
  countTurnActions?: boolean
  children?: ReactNode
}) => (
  <div
    data-slot="composer-track"
    data-composer-track={name}
    data-folded={folded || undefined}
    data-tight={tight || undefined}
    data-fitted={fitted || undefined}
    data-count-turn-actions={name === 'send' && countTurnActions || undefined}
    className={`${styles.track} ${wideTrackClass[name]} ${folded ? foldedTrackClass[name] ?? '' : ''} ${tight ? tightTrackClass[name] ?? '' : ''} ${contentSized ? styles.trackContentSized ?? '' : ''} ${roomy ? styles.trackRoomy ?? '' : ''} ${shrinkable ? styles.trackShrinkable ?? '' : ''}`}
    style={name === 'context' ? { width: `var(--hd-composer-track-context-${tight ? 'tight' : folded ? 'folded' : 'wide'})` } : undefined}
  >
    {children}
  </div>
)

/**
 * A toolbar value with nothing else to pick: the mark and the word its menu
 * would have, without the chevron that would promise one. Folded, the mark
 * stays and the word is kept for assistive technology.
 */
export const ComposerFact = ({ icon, title, folded = false, children }: {
  readonly icon: ReactNode
  readonly title: string
  readonly folded?: boolean
  readonly children: ReactNode
}) => <span data-slot="composer-fact" className={styles.fact} title={title}>
  {icon}
  <Text role="row" className={folded ? 'sr-only' : 'truncate'}>{children}</Text>
</span>
