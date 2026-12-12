import { PREVIEW_SESSION_KEY, previewStore, store } from './harness'

const session = store.getSnapshot().sessions.get(PREVIEW_SESSION_KEY)!

/** One modified file with context around two changes — enough to pick a line, then a range. */
const PATCH = [
  'diff --git a/src/review.ts b/src/review.ts',
  '--- a/src/review.ts',
  '+++ b/src/review.ts',
  '@@ -10,6 +10,7 @@',
  ' const ready = false',
  '-const label = "Review"',
  '+const label = "Reviewed"',
  '+const hint = "Pick a line to quote it"',
  ' export const show = () => label',
  ' export const reset = () => undefined',
  '',
].join('\n')

/**
 * The real Changes inspector over a working tree with one modified file, so the
 * diff it opens carries the line controls a turn's read-only diff does not.
 */
export const quoteChangesStore = (() => {
  const quoted = previewStore({ home: '/preview', sessions: new Map([[PREVIEW_SESSION_KEY, { ...session, cwd: '/preview/code/project' }]]) })
  quoted.transport.request = (async (method: string) => {
    if (method === 'git/status') {
      return { root: '/preview/code/project', branch: 'main', ahead: 0, behind: 0, files: [{ path: 'src/review.ts', status: 'modified', staged: false }] }
    }
    if (method === 'git/diff') return { diff: PATCH }
    return null
  }) as unknown as typeof quoted.transport.request
  return quoted
})()
