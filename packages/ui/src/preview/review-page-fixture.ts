import type { GitStatus, HostMethodName, HostParams } from '@harnessdesk/protocol'
import type { AppStore } from '../state/store'
import { previewStore } from './harness'
import { frameDestinationStore } from './frame-destination-store'
export type ReviewScene = 'tree' | 'answered' | 'empty' | 'not-repository' | 'large' | 'folded' | 'long'
const TREE_DIFF = [
  'diff --git a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1,2 +1,2 @@', '-old line', '+new line', ' kept',
  '@@ -10,1 +10,2 @@', ' context', '+another',
  'diff --git a/docs/guide.md b/docs/guide.md', '--- a/docs/guide.md', '+++ b/docs/guide.md', '@@ -1 +1,2 @@', ' hi', '+there',
].join('\n')
const STAGED_DIFF = ['diff --git a/ready.txt b/ready.txt', '--- /dev/null', '+++ b/ready.txt', '@@ -0,0 +1 @@', '+ready'].join('\n')
const LARGE_DIFF = ['diff --git a/large.txt b/large.txt', '--- a/large.txt', '+++ b/large.txt', '@@ -1 +1,100 @@', '-old',
  ...Array.from({ length: 100 }, (_, i) => `+synthetic line ${i} with enough text to exercise the quote cap`)].join('\n')
/** What the last answer changed, when work was sent back once. */
const ANSWERED_DIFF = ['diff --git a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -10,1 +10,2 @@', ' context', '+another'].join('\n')
/** A small note beside a lock file whose change is past the review page's fold. */
const FOLDED_DIFF = ['diff --git a/NOTE.txt b/NOTE.txt', '--- /dev/null', '+++ b/NOTE.txt', '@@ -0,0 +1,2 @@', '+Checkout retry notes',
  '+Retry a temporary 502 with a bounded backoff.',
  'diff --git a/package-lock.json b/package-lock.json', '--- a/package-lock.json', '+++ b/package-lock.json', '@@ -0,0 +1,450 @@',
  ...Array.from({ length: 450 }, (_, i) => `+  "synthetic-package-${i}": "1.0.${i}",`)].join('\n')
/** Six files, each taller than a screen: the file list has to stay in view for the last one to be reachable. */
const LONG_PATHS = ['docs/guide.md', 'docs/setup.md', 'src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts']
const LONG_DIFF = LONG_PATHS.flatMap(path => [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, '@@ -1 +1,60 @@', '-old',
  ...Array.from({ length: 60 }, (_, i) => `+synthetic line ${i} of ${path}`)]).join('\n')
/** Synthetic review reads on the same real navigation store as the page fixtures. */
export const reviewPageStore = (scene: ReviewScene): AppStore => {
  const store = frameDestinationStore(previewStore())
  const delegate = store.transport.request.bind(store.transport)
  const files: GitStatus['files'] = scene === 'empty' ? [] : scene === 'large'
    ? [{ path: 'large.txt', status: 'modified', staged: false }]
    : scene === 'folded'
      ? [{ path: 'NOTE.txt', status: 'added', staged: false }, { path: 'package-lock.json', status: 'modified', staged: false }]
    : scene === 'long' ? LONG_PATHS.map((path): GitStatus['files'][number] => ({ path, status: 'modified', staged: false }))
    : [{ path: 'src/a.ts', status: 'modified', staged: false }, { path: 'docs/guide.md', status: 'modified', staged: false }, { path: 'ready.txt', status: 'added', staged: true }]
  store.transport.request = (async (method: HostMethodName, params: HostParams<HostMethodName>) => {
    if (method === 'git/status') {
      if (scene === 'not-repository') throw new Error('Synthetic non-repository')
      const root = (params as { root: string }).root
      const status: GitStatus = { root, branch: 'main', ahead: 0, behind: 0, files, concluding: null }
      return status
    }
    // The demo folder is a project of two repositories, whose Changes keeps a group for each even when both are
    // clean. The empty scene is one repository with nothing changed, so it shows the empty state on its own.
    if (method === 'workspace/repositories/read' && scene === 'empty') {
      const root = (params as { root: string }).root
      return { anchor: root, kind: 'repository', members: [], found: [], decided: true }
    }
    if (method === 'session/reviewParts') return { head: null, started: true, marked: scene === 'answered', rewritten: false, shared: scene === 'answered',
      commits: scene === 'answered' ? [{ sha: 'b'.repeat(40), subject: 'Keep the old line readable' }, { sha: 'a'.repeat(40), subject: 'Replace the old line' }] : [] }
    if (method === 'session/reviewSince') return scene === 'answered'
      ? { message: 1, since: { state: 'new', diff: ANSWERED_DIFF, unsure: false }, merged: [{ sha: 'c'.repeat(40), name: 'helper/parser' }],
        answers: [{ message: Date.UTC(2026, 0, 5, 9, 5), until: Date.UTC(2026, 0, 5, 9, 20), whole: true, merged: [], since: { state: 'new', diff: ANSWERED_DIFF, unsure: true } }] }
      : { message: null, since: null, merged: [], answers: [] }
    if (method === 'session/reviewCommit') return { standing: 'own' }
    if (method === 'git/commitPatches') return { commits: (params as { shas: readonly string[] }).shas.map(sha => ({ sha, subject: 'Replace the old line', diff: ANSWERED_DIFF })) }
    if (method === 'git/diff') {
      const { path, staged = false, uncommitted = false } = params as { path?: string; staged?: boolean; uncommitted?: boolean }
      const diff = scene === 'empty' || scene === 'not-repository' ? '' : staged ? STAGED_DIFF : scene === 'large' ? LARGE_DIFF : scene === 'folded' ? FOLDED_DIFF : scene === 'long' ? LONG_DIFF : uncommitted ? `${TREE_DIFF}\n${STAGED_DIFF}` : TREE_DIFF
      // As git answers it: one file when one is asked for, else the whole tree.
      return { diff: path ? diff.split(/(?=^diff --git )/m).filter(file => file.startsWith(`diff --git a/${path} `)).join('') : diff }
    }
    return delegate(method, params)
  }) as typeof store.transport.request
  return store
}
