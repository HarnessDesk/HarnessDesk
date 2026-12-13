import { useState } from 'react'
import { Button, PaneColumn, Text } from '../design'
import { WorkspaceMenu } from '../components/WorkspaceMenu'
import { StoreProvider } from '../state/context'
import { AppStore } from '../state/store'
import { useTheme } from '../state/theme'

const path = '/work/storefront'
const query = new URLSearchParams(location.search)
const store = new AppStore('ws://localhost:0/')
let committed = query.has('committed')
Object.assign(store.getSnapshot(), {
  theme: query.get('theme') === 'dark' ? 'dark' : 'light',
  health: { state: 'ready' },
  workspaces: query.has('alias') ? [{ path: '/work/link', realPath: path, name: 'storefront', lastOpenedAt: 1, git: { branch: 'main', sha: null } }] : [],
})
// `&missing`: the project's folder is gone from this path; the menu says so and offers the folder found under the current home.
const missing = query.has('missing')
if (missing) Object.assign(store.getSnapshot(), { home: '/home/jane' })
store.transport.request = (async (method: string, params: { paths?: readonly string[] }) => method === 'workspace/locate'
  ? params.paths!.map(at => missing && at === path
    ? { path: at, state: 'missing', message: `storefront isn't at ${path} anymore.`, found: '/home/jane/work/storefront' }
    : { path: at, state: 'present' })
  : ({ root: path, branch: 'main', headSha: committed ? 'c0ffee1234567890' : null, files: [], ahead: 0, behind: 0 })) as typeof store.transport.request

const Preview = () => {
  useTheme()
  const [open, setOpen] = useState(true)
  return <main className="min-h-screen bg-background text-foreground">
    <PaneColumn inset="reading" page>
      <div className="flex flex-col items-start gap-3">
      <Text role="subject">Storefront project</Text>
      <Button onClick={async () => { committed = true; await store.refreshWorkspaceGit(path) }}>Commit outside the dialog</Button>
      <Button onClick={() => setOpen(true)}>Project actions</Button>
      </div>
    </PaneColumn>
    {open && <WorkspaceMenu group={{ root: path, name: 'storefront', sessions: [], folders: [path], updatedAt: 0 }} current={false} actualRoot={path}
      at={{ x: 40, y: 160 }} onClose={() => setOpen(false)} onNewWorktree={() => {}} />}
  </main>
}
export const RepositoryMenuRepairsPreview = () => <StoreProvider store={store}><Preview /></StoreProvider>
