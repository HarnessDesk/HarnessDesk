import { useEffect, useMemo, useRef } from 'react'

import { sessionBrowserProfile, splitSessionKey } from '@harnessdesk/protocol'

import type { AppSnapshot, AppStore } from '../state/store'
import { hasInlineBrowser } from './desktop'

/**
 * An agent handing the browser to the person brings its page to the front,
 * where the bar that hands it back is. Once per hand-off: the person may look
 * elsewhere while they wait for a code, and that is theirs to do.
 *
 * Only the in-app pane. In the person's own browser or a separate window the
 * page is not in a pane, and the card in the conversation answers; bringing a
 * pane forward there would show a page that is not the one being used.
 */
export const useFrontBrowserHandoffs = (
  approvals: AppSnapshot['approvals'],
  placement: AppSnapshot['browserPrefs']['placement'],
  store: Pick<AppStore, 'focusDrivenBrowserTab'>,
): void => {
  const handoffs = useMemo(() => approvals
    .filter(({ approval }) => approval.type === 'permission' && approval.browser?.kind === 'handoff')
    .map(({ key, approval }) => ({ key, id: approval.id })), [approvals])
  const fronted = useRef(new Set<string>())
  const inPane = hasInlineBrowser() && placement === 'pane'
  useEffect(() => {
    if (!inPane) return
    for (const { key, id } of handoffs) {
      if (fronted.current.has(id)) continue
      fronted.current.add(id)
      const { runtime, id: session } = splitSessionKey(key)
      // The agent's page is the one to use, so it comes forward even over a
      // tab the person chose.
      store.focusDrivenBrowserTab(sessionBrowserProfile(runtime, session), { force: true })
    }
  }, [handoffs, inPane, store])
}
