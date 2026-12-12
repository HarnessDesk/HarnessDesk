// Required jobs from .github/workflows/ci.yml.
export const REQUIRED_CHECKS = Object.freeze([
  'Build, typecheck, test',
  'UI system browser integration',
  'UI system native integration',
])
const REQUIRED_CHECK_APP = 'github-actions'

export interface LandingCheckRun {
  readonly name: string
  readonly id?: number | string
  readonly started_at?: string | null
  readonly status?: string
  readonly conclusion?: string | null
  readonly head_sha?: string
  readonly app?: { readonly slug?: string } | null
  readonly check_suite?: { readonly id?: number | null } | null
}

export const isHarnessDeskRepository = (repository: string): boolean =>
  repository.toLowerCase() === 'harnessdesk/harnessdesk'

export const isReleaseLanding = (head: string, base: string, isCrossRepository: boolean | undefined): boolean =>
  isCrossRepository === false && head === 'development' && base === 'main'

export const requiresFullLandingCI = (head: string, base: string): boolean =>
  base !== 'development' || head === 'development' || head.startsWith('batch/')

// A run that has not started has no `started_at`, and it is the latest attempt
// there is: a rerun still queued must hide the older success it is about to
// replace, never sit behind it (it used to sort as the oldest, so a queued
// rerun next to an older success read as green). A run without a start time is
// newer than any run with one, and the id settles runs that tie.
// Only a non-empty string is a start time: null, undefined and '' all mean the
// run has not started, and an empty string must not be compared as if it were
// a very old timestamp.
const startedAt = (run: LandingCheckRun) => (typeof run.started_at === 'string' && run.started_at !== '' ? run.started_at : null)

const newestFirst = (a: LandingCheckRun, b: LandingCheckRun) => {
  const aStarted = startedAt(a)
  const bStarted = startedAt(b)
  if (aStarted === null && bStarted !== null) return -1
  if (aStarted !== null && bStarted === null) return 1
  if (aStarted !== null && bStarted !== null) {
    const time = bStarted.localeCompare(aStarted)
    if (time !== 0) return time
  }
  return Number(b.id ?? 0) - Number(a.id ?? 0)
}

/** Pure check-run decision. Only the newest run of each name is considered. */
export const assessCheckRuns = (checkRuns: readonly LandingCheckRun[], headSha: string, requiredNames: readonly string[] = REQUIRED_CHECKS) => {
  const relevant = checkRuns.filter(check => check.head_sha === headSha && check.app?.slug === REQUIRED_CHECK_APP)
  const newest = new Map<string, LandingCheckRun>()
  for (const check of relevant) {
    const current = newest.get(check.name)
    if (!current || newestFirst(check, current) < 0) newest.set(check.name, check)
  }
  const required = requiredNames.map((name) => {
    const check = newest.get(name)
    const green = check?.status === 'completed' && check?.conclusion === 'success'
    return { name, check, green }
  })
  return { green: required.every(({ green }) => green), required, newest }
}

// The tier is a check name, so gh pr checks shows it too. Require the newest
// marker, from the same workflow check suite as every required aggregate. An
// older full run (or a full marker from another workflow) cannot bless a PR run.
export const hasLandingCITier = (decision: ReturnType<typeof assessCheckRuns>, { requireFull = false } = {}) => {
  const proof = [...decision.newest.values()].filter(check => check.name.startsWith('CI tier: ')).sort(newestFirst)[0]
  const inputs = decision.newest.get('UI integration inputs')
  const suite = proof?.check_suite?.id
  return (proof?.name === 'CI tier: full' || (!requireFull && proof?.name === 'CI tier: scoped'))
    && proof.status === 'completed' && proof.conclusion === 'success'
    && suite != null
    && inputs?.status === 'completed' && inputs.conclusion === 'success'
    && inputs.check_suite?.id === suite
    && decision.required.every(({ check }) => check?.check_suite?.id === suite)
}

export const hasFullCITier = (decision: ReturnType<typeof assessCheckRuns>) => hasLandingCITier(decision, { requireFull: true })
