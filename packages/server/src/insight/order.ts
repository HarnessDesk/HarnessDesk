/** Stable ranking that leaves every unmeasured slot exactly where it was. */
export function rankKnownSlots<T>(order: readonly T[], costOf: (seat: T) => number | null | undefined): T[] {
  const known = order.flatMap((seat, index) => {
    const cost = costOf(seat)
    return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? [{ seat, index, cost }] : []
  })
  const ranked = [...known].sort((a, b) => a.cost - b.cost || a.index - b.index)
  const result = [...order]
  known.forEach(({ index }, i) => { result[index] = ranked[i]!.seat })
  return result
}

export function assertOrderUnchanged(expected: string, current: string): void {
  if (expected !== current) throw new Error('Seats changed while you were choosing. Refresh and try again.')
}
