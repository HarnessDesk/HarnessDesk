import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** The account service a released desk signs in to. */
export const PRODUCTION_CLOUD_URL = 'https://app.harnessdesk.app'
/**
 * The account service a desk run out of a checkout signs in to, so development and test desks never create
 * production accounts or wake production's database.
 */
export const STAGING_CLOUD_URL = 'https://app-staging.harnessdesk.app'

/**
 * The account service this desk uses: `HARNESSDESK_CLOUD_URL` when it is set, whatever the build; otherwise staging
 * for a build run from source and production for a released one. A launcher that cannot say which it is passes
 * nothing, and the account falls back to production.
 */
export const accountCloudUrl = ({ source, env }: { readonly source: boolean; readonly env: Readonly<Record<string, string | undefined>> }): string =>
  env['HARNESSDESK_CLOUD_URL'] ?? (source ? STAGING_CLOUD_URL : PRODUCTION_CLOUD_URL)

/**
 * Whether the host whose compiled entry is in `entryDir` (`packages/server/dist/src`) runs out of a checkout: the
 * TypeScript it was compiled from is beside it. The headless host archive (`script/package-headless.mjs`) carries the
 * package's published files, which hold no source, so a host installed from it never is.
 */
export const runsFromCheckout = (entryDir: string): boolean => existsSync(join(entryDir, '..', '..', 'src', 'bin.ts'))
