export const quietDuration = (since: number, now: number): string =>
  `No activity for ${Math.max(0, Math.floor((now - since) / 60_000))} min.`
