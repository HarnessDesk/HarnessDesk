import type { MeterReading, UsageMeter } from './meter.js'

/** Read the configured billing method only. A separate CLI sign-in cannot
 * establish this account's allowance and may start interactive authorization. */
export class AgyMeter implements UsageMeter {
  readonly id = 'key-billing'
  readonly localBillingOnly = true
  readonly source = { kind: 'runtime', label: 'from the configured billing method' } as const

  constructor(private readonly hasKey: () => boolean, private readonly now = Date.now) {}

  watchPaths(): readonly string[] { return [] }

  async read(): Promise<MeterReading | null> {
    if (!this.hasKey()) return null
    return {
      account: null, plan: null, lanes: [], credits: null, reached: null,
      billing: { kinds: ['metered'] }, fetchedAt: this.now(), staleAfterMs: 5 * 60_000,
    }
  }
}
