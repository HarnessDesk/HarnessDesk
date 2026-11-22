import { useMemo } from 'react'
import { runtimeId, sessionId, sessionKey, turnId, type AgentItem, type FileChange, type Turn } from '@harnessdesk/protocol'

import { TurnFiles } from '../components/TurnFiles'
import { PaneProvider, StoreProvider, useSnapshot } from '../state/context'
import { useTheme } from '../state/theme'
import { previewStore } from './harness'
import { Frame } from './main'

/**
 * The end-of-turn files card when a turn edited one file three times and a
 * shell command wrote another (#2297, #2298).
 *
 * `?end-card` draws it as an agent that reports only its edits leaves it (the
 * card shows the net change of the one file and says one more file changed),
 * and as an agent whose turn carries its own diff (both files listed, no note).
 * Placeholder paths and names only.
 */
const ROOT = '/workspace/storefront'
const KEY = sessionKey(runtimeId('demo'), sessionId('end-card'))

const edit = (before: string, after: string): FileChange => ({
  path: `${ROOT}/src/cart.ts`, kind: { type: 'update' }, diff: `@@ -1 +1 @@\n-${before}\n+${after}\n`,
})
// The same line rewritten three times: three edits, one line changed.
const EDITS: readonly FileChange[] = [
  edit('const limit = 1', 'const limit = 2'),
  edit('const limit = 2', 'const limit = 5'),
  edit('const limit = 5', 'const limit = 10'),
]
const SHELL: AgentItem = {
  id: 'end-card-shell' as never, type: 'command', command: "cat > scripts/seed.sh <<'EOF'\necho seeding\nEOF", cwd: ROOT,
  origin: 'agent', status: 'completed', actions: [], output: '', exitCode: 0, durationMs: 40,
}
const SEED_DIFF = 'diff --git a/scripts/seed.sh b/scripts/seed.sh\nnew file mode 100644\n--- /dev/null\n+++ b/scripts/seed.sh\n@@ -0,0 +1,2 @@\n+#!/bin/sh\n+echo seeding\n'
const CART_DIFF = 'diff --git a/src/cart.ts b/src/cart.ts\n--- a/src/cart.ts\n+++ b/src/cart.ts\n@@ -1 +1 @@\n-const limit = 1\n+const limit = 10\n'

const EDITS_ONLY: Turn = { id: turnId('end-card-edits'), status: 'completed', items: [SHELL], diff: null }
const WITH_DIFF: Turn = { id: turnId('end-card-diff'), status: 'completed', items: [SHELL], diff: CART_DIFF + SEED_DIFF }

const Panes = () => {
  useTheme()
  const snapshot = useSnapshot()
  const scope = { paneId: snapshot.layout.focused, view: { kind: 'conversation' as const, session: KEY }, sessionKey: KEY }
  return <main className="grid gap-4 p-4">
    <Frame id="end-card-edits" title="Edited three times, plus a file written by a shell command (edits only)">
      <div className="mx-auto max-w-[720px] p-6"><PaneProvider scope={scope}><TurnFiles turn={EDITS_ONLY} changes={EDITS} root={ROOT} /></PaneProvider></div>
    </Frame>
    <Frame id="end-card-diff" title="The same turn, when it carries its own diff">
      <div className="mx-auto max-w-[720px] p-6"><PaneProvider scope={scope}><TurnFiles turn={WITH_DIFF} changes={EDITS} root={ROOT} /></PaneProvider></div>
    </Frame>
  </main>
}

export const EndCardFrames = () => {
  const store = useMemo(() => {
    const made = previewStore({ theme: new URLSearchParams(window.location.search).get('theme') === 'dark' ? 'dark' : 'light' })
    const request = made.transport.request.bind(made.transport) as (method: string, params: unknown) => Promise<unknown>
    ;(made.transport as { request: unknown }).request = async (method: string, params: unknown) => {
      if (method === 'git/status') return { root: ROOT, ahead: 0, behind: 0, files: [
        { path: 'src/cart.ts', status: 'modified', staged: false },
        { path: 'scripts/seed.sh', status: 'untracked', staged: false },
      ] }
      if (method === 'session/turnCommit') return { sha: null }
      return request(method, params)
    }
    return made
  }, [])
  return <StoreProvider store={store}><Panes /></StoreProvider>
}
