import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** The account service a released desk signs in to. */
export const PRODUCTION_CLOUD_URL = 'https://app.harnessdesk.app'
/**
 * The account service a desk run out of a checkout signs in to, so development and test desks never create
 * production accounts or wake production's database.
 */
export const STAGING_CLOUD_URL = 'https://app-staging.harnessdesk.app'

/** Where a desk whose state is in `stateDir` keeps its sealed sign-in to the account service at `origin`: one file per service. */
export const accountSecretsFile = (stateDir: string, origin: string): string =>
  join(stateDir, `account-${createHash('sha256').update(new URL(origin).origin).digest('hex')}.sealed`)

/**
 * The account service this desk uses: `HARNESSDESK_CLOUD_URL` when it is set, whatever the build; otherwise staging
 * for a build run from source and production for a released one. A launcher that cannot say which it is passes
 * nothing, and the account falls back to production.
 *
 * A desk run from source that already holds a production sign-in in `stateDir`, and none on staging, stays on
 * production, since its account and its phone links are there; signing out there moves it to staging. Without
 * `stateDir` there is nothing to keep, and a desk run from source goes to staging.
 */
export const accountCloudUrl = ({ source, env, stateDir }: {
  readonly source: boolean
  readonly env: Readonly<Record<string, string | undefined>>
  readonly stateDir?: string
}): string => {
  const named = env['HARNESSDESK_CLOUD_URL']
  if (named !== undefined) return named
  if (!source) return PRODUCTION_CLOUD_URL
  const signedIn = (origin: string) => stateDir !== undefined && existsSync(accountSecretsFile(stateDir, origin))
  return signedIn(PRODUCTION_CLOUD_URL) && !signedIn(STAGING_CLOUD_URL) ? PRODUCTION_CLOUD_URL : STAGING_CLOUD_URL
}

/**
 * Whether the host whose compiled entry is in `entryDir` (`packages/server/dist/src`) runs out of a checkout: the
 * TypeScript it was compiled from is beside it. The headless host archive (`script/package-headless.mjs`) carries the
 * package's published files, which hold no source, so a host installed from it never is.
 */
export const runsFromCheckout = (entryDir: string): boolean => existsSync(join(entryDir, '..', '..', 'src', 'bin.ts'))
