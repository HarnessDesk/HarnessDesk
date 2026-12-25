/** The views approved for live embedding. Later scenes join this registry. */
export const SCENES = {
  dashboard: { width: 960, height: 600 },
  'dashboard-spend': { width: 672, height: 432 },
  'dashboard-limits': { width: 672, height: 432 },
  'dashboard-activity': { width: 672, height: 432 },
  // The tour: one App window per destination, at the tour's 800 × 500.
  'tour-teams': { width: 800, height: 500 },
  'tour-run': { width: 800, height: 500 },
  'tour-flows': { width: 800, height: 500 },
  'tour-library': { width: 800, height: 500 },
  'tour-runtimes': { width: 800, height: 500 },
  'tour-chats': { width: 800, height: 500 },
  // The hero: the README's race, Side by side on two Browsers.
  'hero-race': { width: 1200, height: 750 },
  // The showcase band: a Run's path, and the Team's board.
  'showcase-run': { width: 1260, height: 520 },
  'showcase-board': { width: 1480, height: 540 },
  // The home page's story (site-demo/home.tsx): one project, one change, start to merge.
  'home-team': { width: 1200, height: 640 },
  // The same page as a phone-wide window, for a narrow screen: the picture stays readable instead of shrinking.
  'home-team-narrow': { width: 480, height: 712 },
  // The README's race on the home page: it opens on the pick, as its still does.
  'home-race': { width: 1200, height: 750 },
  'home-race-narrow': { width: 520, height: 760 },
  // The smaller pictures, two to a row at 588, and each again as a phone-wide one.
  'home-limits': { width: 588, height: 450 },
  'home-switch': { width: 588, height: 450 },
  'home-point': { width: 588, height: 560 },
  'home-walkthrough': { width: 588, height: 560 },
  'home-assistant': { width: 588, height: 640 },
  'home-assistant-narrow': { width: 440, height: 700 },
  'home-limits-narrow': { width: 588, height: 450 },
  'home-switch-narrow': { width: 440, height: 540 },
  'home-point-narrow': { width: 440, height: 560 },
  'home-walkthrough-narrow': { width: 440, height: 640 },
} as const

export type SceneName = keyof typeof SCENES
export const isDashboardScene = (name: SceneName): name is 'dashboard' | 'dashboard-spend' | 'dashboard-limits' | 'dashboard-activity' => name.startsWith('dashboard')
export const isSceneName = (value: string): value is SceneName => Object.hasOwn(SCENES, value)
