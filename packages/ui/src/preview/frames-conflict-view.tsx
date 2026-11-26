import { useEffect, useMemo, useRef, type ReactNode } from 'react'

import { sessionKey, type GitFileStatus, type GitStatus } from '@harnessdesk/protocol'

import { ConflictView } from '../components/ConflictView'
import { ChangesView } from '../components/Details'
import { GitPane } from '../components/GitPane'
import { MountProvider } from '../panels/mount'
import { Text } from '../design'
import { PaneProvider, StoreProvider, useSnapshot, useStore } from '../state/context'
import type { AppStore } from '../state/store'
import { useTheme } from '../state/theme'
import { gitLog, gitRefs } from './git-fixture'

/**
 * A merge that stopped on conflicts, as Changes shows it (#2340): the real
 * `ChangesView` and `ConflictView` over a scripted repository whose files
 * live in memory, so Keep current / Keep incoming / Keep both and Mark
 * resolved write and re-read as they do on a desk.
 *
 * And History opened on another checkout that is mid-merge (#2442): the bar
 * is raised by the read of the tree, not by a merge this pane ran, and names
 * the folder because it is not the conversation's.
 *
 * `?conflict-view` shows every frame; `?conflict-view=<frame id>` one of
 * them; `&theme=dark` the dark theme.
 */

const ROOT = '/code/storefront'
const BRANCH = 'main'
const INCOMING = 'checkout-retry'
const MERGE_MESSAGE = `Merge branch '${INCOMING}' into ${BRANCH}`
// The host pins a merge to a commit id, so that is what the markers carry.
const PINNED = '4be1c0de'.repeat(5)

/** Three conflicts git left in the file; the first is already settled. */
const TWO_OF_THREE = [
  "const endpoint = '/api/checkout'",
  'const backoffMs = 250',
  '',
  'export const checkout = async (cart: Cart) => {',
  '  const body = JSON.stringify(cart)',
  '<<<<<<< HEAD',
  '  const timeout = 8_000',
  '=======',
  '  const timeout = 5_000',
  '  const attempts = 2',
  `>>>>>>> ${PINNED}`,
  "  return retry(() => request('/checkout', { body, timeout }), attempts)",
  '}',
  '',
  'export const receipt = (order: Order) =>',
  '<<<<<<< HEAD',
  '  `Order ${order.id} is confirmed.`',
  '=======',
  '  `Order ${order.id} is confirmed. A receipt is on its way.`',
  `>>>>>>> ${PINNED}`,
  '',
].join('\n')

/** git's diff3 style: the common ancestor between the two sides. */
const DIFF3 = [
  'export const limits = {',
  '<<<<<<< HEAD',
  '  attempts: 3,',
  '  backoffMs: 250,',
  '||||||| merged common ancestors',
  '  attempts: 1,',
  '=======',
  '  attempts: 2,',
  '  timeoutMs: 5_000,',
  '>>>>>>> checkout-retry',
  '}',
  '',
].join('\n')

const SETTLED = 'export const limits = {\n  attempts: 2,\n  timeoutMs: 5_000,\n}\n'

const STAGED_DIFF = [
  'diff --git a/src/api/retry.ts b/src/api/retry.ts',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/src/api/retry.ts',
  '@@ -0,0 +1,7 @@',
  '+export const retry = async <T,>(run: () => Promise<T>, attempts: number): Promise<T> => {',
  '+  for (let tried = 1; ; tried += 1) {',
  '+    try { return await run() } catch (error) {',
  '+      if (tried >= attempts) throw error',
  '+    }',
  '+  }',
  '+}',
  '',
].join('\n')

/** A repository in memory: what status says, and the files a save writes. */
const repository = (files: readonly GitFileStatus[], disk: Record<string, string>) => {
  let status: GitStatus = { root: ROOT, branch: BRANCH, ahead: 0, behind: 0, files, concluding: 'merge' }
  const hashes = new Map<string, number>()
  const hashOf = (path: string): string => `frame-${hashes.get(path) ?? 0}`
  return async (method: string, params?: unknown): Promise<unknown> => {
    const asked = (params ?? {}) as { path?: string; paths?: readonly string[]; content?: string; expectedHash?: string; staged?: boolean }
    switch (method) {
      case 'git/status': return status
      case 'git/concludingMessage': return { message: MERGE_MESSAGE }
      case 'git/conflictMarkerSize': return { size: 7 }
      case 'git/diff': return { diff: asked.staged && asked.path === 'src/api/retry.ts' ? STAGED_DIFF : '' }
      case 'workspace/readFile': {
        const content = disk[asked.path ?? '']
        return content === undefined ? { kind: 'missing' } : { kind: 'text', content, hash: hashOf(asked.path!), truncated: false }
      }
      case 'file/save': {
        const path = asked.path ?? ''
        if (asked.expectedHash !== hashOf(path)) return { saved: false, conflict: { content: disk[path] ?? '', hash: hashOf(path) } }
        disk[path] = asked.content ?? ''
        hashes.set(path, (hashes.get(path) ?? 0) + 1)
        return { saved: true, hash: hashOf(path) }
      }
      case 'git/stage': {
        const staged = new Set(asked.paths ?? [])
        status = { ...status, files: status.files.map((file) => (staged.has(file.path) ? { ...file, status: 'modified', staged: true } : file)) }
        return null
      }
      default: return null
    }
  }
}

/** The page's own store, with a repository of the frame's own under it. */
const FrameStore = ({ request, children }: { request: ReturnType<typeof repository>; children: ReactNode }) => {
  const page = useStore()
  const snapshot = useSnapshot()
  const store = useMemo(() => {
    const seen = { ...snapshot, workspace: { path: ROOT, name: 'storefront', lastOpenedAt: 1 } }
    return {
      subscribe: page.subscribe.bind(page),
      getSnapshot: () => seen,
      notice: page.notice.bind(page),
      focusPane: () => {},
      openFile: () => {},
      transport: { request },
    } as unknown as AppStore
  }, [page, snapshot, request])
  return <StoreProvider store={store}>{children}</StoreProvider>
}

const MERGE_FILES: readonly GitFileStatus[] = [
  { path: 'src/api/checkout.ts', status: 'conflicted', staged: false },
  { path: 'src/api/retry.ts', status: 'added', staged: true },
  { path: 'src/api/checkout.test.ts', status: 'modified', staged: true },
  { path: 'README.md', status: 'modified', staged: true },
]

/** Changes mid-merge, with the conflicted file open, as a click leaves it. */
const PaneScene = () => {
  const request = useMemo(() => repository(MERGE_FILES, { [`${ROOT}/src/api/checkout.ts`]: TWO_OF_THREE }), [])
  const frame = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let tries = 0
    const open = window.setInterval(() => {
      const row = [...(frame.current?.querySelectorAll('button') ?? [])].find((button) => button.textContent?.includes('checkout.ts'))
      if (row || ++tries > 40) window.clearInterval(open)
      row?.click()
    }, 50)
    return () => window.clearInterval(open)
  }, [])
  const key = sessionKey('frame', 'conflict-view')
  return (
    <FrameStore request={request}>
      <PaneProvider scope={{ paneId: 'conflict-frame', keyboardMountId: 'tool', view: { kind: 'conversation', session: key }, sessionKey: key }}>
        <div ref={frame} className="flex h-[720px] w-[600px] flex-col bg-(--hd-background)">
          <ChangesView />
        </div>
      </PaneProvider>
    </FrameStore>
  )
}

/** The conflict view alone, over one file. */
const FileScene = ({ content }: { content: string }) => {
  const path = `${ROOT}/src/api/limits.ts`
  const request = useMemo(() => repository([{ path: 'src/api/limits.ts', status: 'conflicted', staged: false }], { [path]: content }), [content, path])
  return (
    <FrameStore request={request}>
      <div className="w-[600px] bg-(--hd-background) p-3">
        <ConflictView path={path} repository={{ root: ROOT, path: 'src/api/limits.ts' }} branch={BRANCH} mergeMessage={MERGE_MESSAGE} onResolved={() => {}} />
      </div>
    </FrameStore>
  )
}

/**
 * History on a second checkout of the repository, found mid-merge: a merge
 * someone ran in a terminal there. The conversation works in `ROOT`.
 */
const HistoryScene = () => {
  const page = useStore()
  const snapshot = useSnapshot()
  const store = useMemo(() => {
    const checkout = `${ROOT}-hotfix`
    const status: GitStatus = {
      root: checkout, branch: BRANCH, ahead: 0, behind: 0, files: MERGE_FILES, concluding: 'merge', mergeHead: PINNED,
    }
    const request = async (method: string): Promise<unknown> => {
      switch (method) {
        case 'git/status': return status
        case 'git/log': return gitLog()
        case 'git/refs': return gitRefs()
        case 'git/worktrees': return []
        default: return null
      }
    }
    const seen = { ...snapshot, workspace: { path: ROOT, name: 'storefront', lastOpenedAt: 1 } }
    const own: Record<PropertyKey, unknown> = { getSnapshot: () => seen, transport: { request } }
    // Everything else — provenance, notices, the panel verbs — is the page's.
    return new Proxy(page, {
      get: (target, key) => key in own ? own[key] : typeof Reflect.get(target, key) === 'function' ? (Reflect.get(target, key) as (...args: unknown[]) => unknown).bind(target) : Reflect.get(target, key),
    }) as AppStore
  }, [page, snapshot])
  return (
    <StoreProvider store={store}>
      <MountProvider scope={{ area: 'main', id: 'conflict-history', view: { kind: 'git', root: `${ROOT}-hotfix` } }}>
        <div className="flex h-[520px] w-[900px] flex-col bg-(--hd-background)">
          <GitPane />
        </div>
      </MountProvider>
    </StoreProvider>
  )
}

export const CONFLICT_VIEW_FRAMES = [
  ['pane', 'A merge stopped on a conflict: two of three left, the merged files beside it', () => <PaneScene />],
  ['diff3', 'A diff3 conflict, with the common ancestor between the sides', () => <FileScene content={DIFF3} />],
  ['settled', 'No markers left: mark the file resolved', () => <FileScene content={SETTLED} />],
  ['history', 'History on another checkout found mid-merge: the bar names the folder and offers the way out', () => <HistoryScene />],
] as const

export const ConflictViewFrames = ({ selected }: { selected: string | null }) => {
  useTheme()
  return (
    <div className="flex flex-col gap-10 bg-(--hd-background) p-8">
      {CONFLICT_VIEW_FRAMES.filter(([id]) => !selected || id === selected).map(([id, title, Scene]) => (
        <section key={id} data-frame-id={`conflict-view-${id}`} className="flex flex-col gap-2">
          <Text role="meta" as="h2">{title}</Text>
          <div data-conflict-view-frame={id} className="w-fit overflow-hidden rounded-(--hd-radius-lg) border border-(--hd-border)">
            <Scene />
          </div>
        </section>
      ))}
    </div>
  )
}
