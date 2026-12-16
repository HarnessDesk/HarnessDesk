import type { Session } from '@harnessdesk/protocol'

type QuietFact = Pick<Session, 'quietSince'>

export const quietSinceOf = (live: QuietFact | undefined, summary: QuietFact | undefined): number | undefined =>
  live ? live.quietSince : summary?.quietSince

export const quietDuration = (since: number, now: number): string =>
  `No activity for ${Math.max(0, Math.floor((now - since) / 60_000))} min.`
