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

const serviceDigest = (origin: string): string => createHash('sha256').update(new URL(origin).origin).digest('hex')
/** Where a desk whose state is in `stateDir` keeps its sealed sign-in to the account service at `origin`: one file per service. */
export const accountSecretsFile = (stateDir: string, origin: string): string => join(stateDir, `account-${serviceDigest(origin)}.sealed`)
/** Where that desk keeps what it knows of its record on that service's account, beside the sealed file and outside the keystore. */
export const accountRecordFile = (stateDir: string, origin: string): string => join(stateDir, `account-${serviceDigest(origin)}.desk.json`)

type Launch = { readonly source: boolean; readonly env: Readonly<Record<string, string | undefined>> }

/**
 * The account service this desk uses: `HARNESSDESK_CLOUD_URL` when it is set, whatever the build; otherwise staging
 * for a build run from source and production for a released one. A launcher that cannot say which it is passes
 * nothing, and the account falls back to production.
 */
export const accountCloudUrl = ({ source, env }: Launch): string =>
  env['HARNESSDESK_CLOUD_URL'] ?? (source ? STAGING_CLOUD_URL : PRODUCTION_CLOUD_URL)

/**
 * The service a desk stays signed in to instead of `accountCloudUrl`, while it holds a finished sign-in there and none
 * on its own service: production, for a desk run from source without `HARNESSDESK_CLOUD_URL`, so a desk signed in to
 * production before staging became the default keeps its account and phone links until it signs out.
 */
export const accountStayCloudUrl = ({ source, env }: Launch): string | undefined =>
  source && env['HARNESSDESK_CLOUD_URL'] === undefined ? PRODUCTION_CLOUD_URL : undefined

/**
 * Whether the host whose compiled entry is in `entryDir` (`packages/server/dist/src`) runs out of a checkout: the
 * TypeScript it was compiled from is beside it. The headless host archive (`script/package-headless.mjs`) carries the
 * package's published files, which hold no source, so a host installed from it never is.
 */
export const runsFromCheckout = (entryDir: string): boolean => existsSync(join(entryDir, '..', '..', 'src', 'bin.ts'))
