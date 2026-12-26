/** A duration, in the shortest unit that still reads as one figure — "496ms", "1.2s", "3m". Shared with any live line that reads the same clock. */
export const formatDuration = (ms: number): string =>
  ms < 1000 ? `${Math.round(ms)}ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 60_000)}m`
