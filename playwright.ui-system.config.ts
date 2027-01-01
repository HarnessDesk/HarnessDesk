import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ciBrowserWorkers, hasE2EBuild } from './script/ui-system-run.mjs'

import { defineConfig, devices } from '@playwright/test'

/**
 * The port this suite's dev server binds. `reuseExistingServer: false` means
 * a second checkout running this suite at the same time kills the first
 * run's server the moment its own `webServer` starts on the same port —
 * `ERR_CONNECTION_REFUSED` failures that have nothing to do with the change
 * under test (#995).
 *
 * `PLAYWRIGHT_UI_SYSTEM_PORT` overrides the port outright. Otherwise it is
 * derived from a hash of this file's own directory — the repository root —
 * so the same checkout always lands on the same port (stable across runs,
 * so a developer's muscle memory and any port-scoped tooling keep working)
 * while a different worktree's checkout, at a different path, very likely
 * lands on a different one. The range is picked clear of this repo's other
 * fixed dev ports (5273, 5274, 5599).
 */
const PORT_RANGE_BASE = 5600
const PORT_RANGE_SIZE = 200
const derivedPort = (seed: string): number =>
  PORT_RANGE_BASE + (createHash('sha256').update(seed).digest().readUInt32BE(0) % PORT_RANGE_SIZE)

const repoRoot = path.dirname(fileURLToPath(import.meta.url))
const envPort = Number(process.env.PLAYWRIGHT_UI_SYSTEM_PORT)
const port = Number.isInteger(envPort) && envPort > 0 ? envPort : derivedPort(repoRoot)
const origin = `http://127.0.0.1:${port}`
const staticServer = process.env.UI_SYSTEM_SERVER === 'static'
if (staticServer && !hasE2EBuild(repoRoot)) {
  throw new Error('Missing packages/ui/dist-e2e; run pnpm run build:node then pnpm run build:e2e before UI_SYSTEM_SERVER=static.')
}
const reportGroup = process.env.UI_SYSTEM_REPORT_GROUP
const reportRoot = `./output/playwright/ui-system${reportGroup === 'static' || reportGroup === 'dev' ? `/${reportGroup}` : ''}`

/**
 * How many browsers run at once. One anywhere but CI: a Mac that other work
 * shares should not have several started on it, and a re-record of a baseline
 * (`UPDATE_METRICS`, `UPDATE_ALIGNMENT`) must stay a run of one file at a time.
 * On CI's dev server, half the cores: each browser draws
 * on a core of its own and the compiling dev server needs one more. Three on a
 * four-core runner was tried first, and two of six shards then ran their tests
 * twice as slowly as the other four, with a test timing out in each of two.
 *
 * `PLAYWRIGHT_UI_SYSTEM_WORKERS` overrides it except while recording a baseline.
 * Built pages do no module transformation: use up to three browsers, leaving
 * one of a four-core runner's cores for the test driver and static server.
 */
const envWorkers = Number(process.env.PLAYWRIGHT_UI_SYSTEM_WORKERS)
const workers =
  process.env.UPDATE_METRICS === '1' || process.env.UPDATE_ALIGNMENT === '1'
    ? 1
    : Number.isInteger(envWorkers) && envWorkers > 0
      ? envWorkers
      : process.env.CI
        ? ciBrowserWorkers(os.availableParallelism(), staticServer)
        : 1

/**
 * Local browser coverage and scoped/full CI proof.
 *
 * Scoped pull-request CI runs every affected browser spec; unknown selection
 * evidence and high-risk inputs start full CI. Native integration remains
 * full-only. Local `check:push` still selects reached and edited specs
 * with `UI_SYSTEM_MATRIX=pr` (see `script/ci-changes.mjs`). The frame specs below
 * skip cases whose title names the dark theme: theme variables change colour,
 * not geometry. Colour contracts retain both themes in every browser run.
 * Full-tier runs on main and development (main pushes, the nightly run, their
 * manual dispatches) read both themes for every spec with
 * `UI_SYSTEM_MATRIX=full`; the rest of the full tier reads every spec in the
 * pull-request matrix (`script/ci-changes.mjs`).
 *
 * Skipped by default is wrong for a new spec, so the list is the other way
 * round: a `frame-*` spec is a geometry spec until it is named here. The
 * popup contracts (`frame-contract-popup-*`) are neither: they render each
 * destination once, light, and read its ink again after switching the theme
 * in place, so every run checks both themes and no title names one
 * (`frame-contract-popup-snapshot.ts`).
 * `script/ci-browser-plan.test.mjs` fails a spec that asserts a colour and is
 * not listed.
 */
export const COLOUR_SPECS = [
  'frame-contract-conversation', 'frame-contract-dashboard', 'frame-contract-dialogs', 'frame-contract-left-headings', 'frame-contract-left-rows', 'frame-contract-left-surfaces', 'frame-contract-menus',
  'frame-contract-palette', 'frame-contract-reconcile', 'frame-contract-teams', 'frame-contract-tools',
  'frame-contract-top-bar', 'frame-final-columns', 'frame-final-selection', 'frame-final-tiles',
  'frame-fix9', 'frame-fix10', 'frame-owner5d', 'frame-page-band-headings', 'frame-tool-bodies',
] as const
// Playwright matches `grep` against the project name, the file and the title joined by spaces.
export const geometryInDark = new RegExp(`^ *(?!(?:${COLOUR_SPECS.join('|')})\\.spec\\.ts )frame-[\\w-]+\\.spec\\.ts .*\\bdark\\b`)
const pullRequestMatrix = process.env.UI_SYSTEM_MATRIX === 'pr'

export default defineConfig({
  testDir: './e2e/ui-system',
  outputDir: `${reportRoot}/results`,
  // The frame wall's approved frames (frame-wall.spec.ts): local only, under
  // output/, never committed.
  snapshotPathTemplate: './output/playwright/ui-system/approved/{arg}{ext}',
  // Every test starts from its own page, and none reads what another left
  // behind, so with several workers they are dealt out one by one rather than
  // a file at a time: a file of sixty tests then keeps all of them busy
  // instead of holding one.
  fullyParallel: workers > 1,
  workers,
  retries: 0,
  ...(pullRequestMatrix ? { grepInvert: geometryInDark } : {}),
  // The defaults (30s a test, 5s an assertion) are sized for a browser that has
  // the machine to itself. Beside another, and the dev server, a test that takes
  // twenty seconds alone takes longer; the limit is for a test that is stuck,
  // not for one that is slow because its neighbour is busy. CI's slowest machines
  // took 100 seconds for tests that were well; a stuck one ends on its assertion.
  ...(workers > 1 ? { timeout: 180_000, expect: { timeout: 10_000 } } : {}),
  reporter: [['list'], ['html', { outputFolder: `${reportRoot}/report`, open: 'never' }]],
  use: {
    baseURL: origin,
    ...devices['Desktop Chrome'],
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
    reducedMotion: 'reduce',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: staticServer
      ? `pnpm --filter @harnessdesk/ui exec vite preview --outDir dist-e2e --host 127.0.0.1 --port ${port} --strictPort`
      : `pnpm --filter @harnessdesk/ui exec vite --host 127.0.0.1 --port ${port}`,
    url: `${origin}/design.html?view=propagation`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
})
