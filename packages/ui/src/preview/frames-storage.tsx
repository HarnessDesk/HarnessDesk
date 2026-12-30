import { SettingsPreview as Settings } from './settings-pages'
import { useMemo } from 'react'
import { NO_CAPABILITIES, runtimeId, sessionId, type StorageCleanupPreview, type StorageUsage, type RuntimeInfo } from '@harnessdesk/protocol'

import { StoreProvider } from '../state/context'
import { Frame } from './main'
import { previewStore } from './harness'

const alpha: RuntimeInfo = { id: runtimeId('alpha'), name: 'Alpha', capabilities: NO_CAPABILITIES, presentation: { name: 'Alpha' } }
const changes = { modified: 0, untracked: 0, files: [], ignored: [], ignoredCount: 0, unpushedCommits: 0 }
const candidates: StorageCleanupPreview['candidates'] = [
  { runtime: alpha.id, sessionId: sessionId('clean-b'), title: 'Review the project picker', path: '/preview/worktrees/project-picker', bytes: 0.7 * 1024 ** 3, changes, clean: true },
  { runtime: alpha.id, sessionId: sessionId('dirty'), title: 'Finish the saved draft', path: '/preview/worktrees/saved-draft', bytes: 0.9 * 1024 ** 3,
    changes: { ...changes, modified: 1, untracked: 1, files: ['src/draft.ts', 'notes.txt'], ignoredCount: 2, ignored: ['.env', 'node_modules/'] }, clean: false },
  { runtime: alpha.id, sessionId: sessionId('clean-a'), title: 'Trace the slow startup', path: '/preview/worktrees/startup', bytes: 1.8 * 1024 ** 3, changes, clean: true },
]
const kept: StorageCleanupPreview['kept'] = [
  { runtime: alpha.id, sessionId: sessionId('filtered'), title: 'Draw the new logo', path: '/preview/worktrees/logo',
    reason: 'It could not be checked, because only the Git filter of logo.png can tell whether it holds more than the commit.' },
]
const StorageFrame = ({ scene }: { scene: string }) => {
  const own = useMemo(() => {
    const store = previewStore({ runtimes: [alpha], activeRuntime: alpha.id, workspaces: [], accountsByRuntime: {}, history: [] })
    const usage: StorageUsage = { database: { bytes: 148 * 1024 ** 2 },
      snapshots: { count: 3, bytes: 420 * 1024 ** 2, files: ['2026-10-09', '2026-10-08', '2026-10-07'].map(day => ({ name: `sessions-${day}.sqlite`, bytes: 140 * 1024 ** 2 })) },
      cachedPreviews: { count: 18, bytes: 86 * 1024 ** 2 },
      worktrees: { count: 24, bytes: 8.6 * 1024 ** 3, kept: 14, computing: scene === 'measuring', unmeasured: scene === 'measuring' ? 3 : 0, sizes: [] } }
    store.subscribeStorageUsage = () => () => {}
    const original = store.transport.request
    store.transport.request = (async (method, params) => {
      if (method === 'storage/usage') return usage
      if (method === 'storage/cleanupPreview') return { candidates, kept, cleanBytes: 2.5 * 1024 ** 3, inventoryToken: 'synthetic-confirmation' } // hd-secrets-ok: synthetic preview inventory stamp
      if (method === 'storage/cleanup') return { removed: 2, kept: 1, freedBytes: 2.5 * 1024 ** 3, refused: [{ path: '/preview/worktrees/saved-draft', reason: 'changed since you looked' }] }
      return original(method, params as never)
    }) as typeof store.transport.request
    return store
  }, [scene])
  return <Frame id={`storage-${scene}`} title={`Storage — ${scene}`}>
    <div className="relative h-[700px]" style={{ transform: 'translateZ(0)' }}><StoreProvider store={own}>
      <Settings section="storage" />
    </StoreProvider></div>
  </Frame>
}
export const StorageFrames = () => {
  const scene = new URLSearchParams(window.location.search).get('storage')
  return <div className="grid gap-4 p-4">{(scene ? [scene] : ['page', 'measuring']).map(scene => <StorageFrame key={scene} scene={scene} />)}</div>
}
