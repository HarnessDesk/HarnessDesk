import { useMemo } from 'react'
import { sessionKey, runtimeId, sessionId, turnId, type FileChange, type GitCommitFile, type HostMethodName, type Turn } from '@harnessdesk/protocol'
import { Button, PaneColumn, Text } from '../design'
import { PlaceControl } from '../components/ComposerControls'
import { CommitDialog } from '../components/GitDialogs'
import { TurnFiles } from '../components/TurnFiles'
import { PaneProvider, StoreProvider, useSnapshot, useStore } from '../state/context'
import { AppStore } from '../state/store'
import { useTheme } from '../state/theme'

const ROOT = '/work/storefront'
const KEY = sessionKey(runtimeId('demo'), sessionId('repository-states'))
const SHA = 'c0ffee1234567890abcdef1234567890abcdef1234'
const LATER = 'beef123'.padEnd(40, '0')
/** What each commit of the committed scenes holds: the turn's two edits, and files it did not report. */
const COMMIT_FILES: Record<string, readonly GitCommitFile[]> = {
  [SHA]: [
    { path: 'src/cart.test.ts', status: 'added', added: 38, removed: 0 },
    { path: 'src/cart.ts', status: 'modified', added: 6, removed: 2 },
    { path: 'src/retry.ts', status: 'modified', added: 1, removed: 1 },
  ],
  [LATER]: [
    { path: 'docs/cart.md', status: 'renamed', oldPath: 'docs/basket.md', added: 2, removed: 1 },
    { path: 'src/old-cart.ts', status: 'deleted', added: 0, removed: 40 },
  ],
}
const changes: readonly FileChange[] = [
  { path: `${ROOT}/src/cart.ts`, kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new\n' },
  { path: `${ROOT}/src/retry.ts`, kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new\n' },
]
const turn: Turn = { id: turnId('repository-turn'), status: 'completed', items: [], diff: null }

const RepositorySurface = ({ unborn, external }: { unborn: boolean; external: boolean }) => {
  useTheme()
  const store = useStore()
  const snapshot = useSnapshot()
  return <main className="min-h-screen bg-background text-foreground">
    <PaneColumn inset="reading" page>
      <Text role="subject">{unborn ? 'Start a conversation in storefront' : 'Update the cart and retry handling'}</Text>
      {unborn ? <PlaceControl /> : <PaneProvider scope={{ paneId: snapshot.layout.focused, view: { kind: 'conversation', session: KEY }, sessionKey: KEY }}><TurnFiles turn={turn} changes={changes} root={ROOT} /></PaneProvider>}
      {external && <Button onClick={async () => {
        await store.transport.request('git/commitAll', { root: ROOT, message: 'Update storefront' })
        if (!unborn) await store.loadWorkspaces()
      }}>Commit outside the dialog</Button>}
    </PaneColumn>
    {snapshot.commitFor && <CommitDialog root={snapshot.commitFor} onDone={done => {
      store.askCommit(null)
      if (done) void store.loadWorkspaces()
    }} />}
  </main>
}

/** Placeholder-only boundary, exercising the real store, menu, dialog and card. */
export const RepositoryStatesPreview = () => {
  const query = new URLSearchParams(location.search)
  const scene = query.get('repository-states')
  const unborn = scene === 'unborn'
  const parts = scene === 'committed-in-parts'
  const store = useMemo(() => {
    const store = new AppStore('ws://localhost:0/')
    let committed = !unborn && scene !== 'external'
    const workspace = () => ({ path: ROOT, name: 'storefront', lastOpenedAt: 1,
      git: { branch: query.has('before') && unborn ? null : 'main', sha: committed ? SHA : null },
      repo: { root: ROOT, worktree: false },
    })
    Object.assign(store.getSnapshot(), { status: 'open', activeSessionKey: KEY,
      workspace: workspace(), workspaces: [workspace()],
      theme: query.get('theme') === 'dark' ? 'dark' : 'light',
    })
    store.transport.request = (async (method: HostMethodName, params?: { sha?: string }) => {
      if (method === 'git/commit') return { sha: params?.sha, files: COMMIT_FILES[params?.sha ?? ''] ?? [] }
      if (method === 'session/turnCommit' && parts) return { sha: SHA, commits: [SHA, LATER], uncommitted: ['src/retry.ts'], before: ['docs/cart.md'] }
      if (method === 'session/turnCommit') return scene === 'committed' || (scene === 'external' && committed) ? { sha: SHA, commits: [SHA] } : { sha: null }
      if (method === 'git/status') return { root: ROOT, branch: 'main', headSha: committed ? SHA : null, ahead: 0, behind: 0,
        files: [{ path: 'README.md', status: 'untracked', staged: false }],
      }
      if (method === 'git/commitAll') { committed = true; return { sha: SHA } }
      if (method === 'workspace/recent') return [scene === 'external'
        ? { ...workspace(), path: '/work/main', name: 'main', git: { branch: 'main', sha: SHA } } : workspace()]
      if (method === 'worktree/list') return []
      return null
    }) as typeof store.transport.request
    return store
  }, [])
  return <StoreProvider store={store}><RepositorySurface unborn={unborn} external={query.has('external')} /></StoreProvider>
}
