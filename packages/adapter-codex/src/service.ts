/** The provider a model route is given for one thread; see `routeParams`. */
export const ROUTE_PROVIDER = 'harnessdesk_route'

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * The name of the model service behind a thread's provider when that service
 * has a key of its own, and null when it goes by the Codex account.
 *
 * A failure from Codex names no provider. The thread does (`modelProvider`),
 * and `model_providers` in the configuration says of each whether it takes the
 * account's sign-in (`requires_openai_auth`). Empty for a service the desk
 * routes to, whose name Codex is not asked for. With no configuration read yet
 * nothing is known, and the account is assumed.
 */
export const keyedService = (config: unknown, provider: string | null | undefined): string | null => {
  if (!provider || provider === 'openai') return null
  if (provider === ROUTE_PROVIDER) return ''
  if (!isRecord(config)) return null
  const table = isRecord(config['model_providers']) ? config['model_providers'][provider] : undefined
  if (!isRecord(table)) return provider
  if (table['requires_openai_auth'] === true) return null
  return typeof table['name'] === 'string' && table['name'].trim() ? table['name'].trim() : provider
}
