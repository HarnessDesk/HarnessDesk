import type { NeedsYouItem, teamOverview } from './team-overview'
import { runPublication } from './review-publication'
import { strandedSentence, type StrandedCard } from './stranded'

export type OverviewAttention =
  | { kind: 'request'; item: NeedsYouItem }
  | { kind: 'seat'; seat: string; title: string; reason: string | null }
  | { kind: 'stranded'; card: number; title: string; reason: string }
  | { kind: 'findings' | 'publication' | 'run' | 'board' | 'person' | 'needs-seat'; title: string; reason: string | null }

/** One list owns both the Overview badge and its answerable body rows. */
export function overviewAttention(model: ReturnType<typeof teamOverview>, extras: {
  needsYou?: boolean
  needsSeat?: boolean
  runReason?: string | null
  personWaits?: readonly { summary: string }[]
  /** Claimed cards nobody is working on; each says why and what to do, never "Review the Board". */
  stranded?: readonly StrandedCard[]
  /**
   * The Run's own story (`teamRunStory`), so its row says what happened rather
   * than "Review the Run". Its detail is the Work view's to say, once, and so
   * is the whole sentence of a stop no step follows: the row takes its short word.
   */
  run?: { readonly title: string; readonly unrouted?: { readonly status: string } } | null
} = {}): OverviewAttention[] {
  const rows: OverviewAttention[] = model.needsYou.map(item => ({ kind: 'request', item }))
  for (const seat of model.seats) {
    if (seat.state === 'needs-you' && !model.needsYou.some(item => item.seat === seat.seat)) {
      rows.push({ kind: 'seat', seat: seat.seat, title: seat.name, reason: seat.reason })
    }
  }
  if (model.run?.waitingFindings) rows.push({kind:'findings',title:'Review the findings',reason:extras.runReason ?? null})
  if (runPublication(model.run?.findingRun, model.run?.publicationOn !== false)?.needsYou) {
    rows.push({kind:'publication',title:'Post the review',reason:model.run?.findingRun?.reason ?? null})
  }
  for (const wait of extras.personWaits ?? []) rows.push({kind:'person',title:wait.summary,reason:null})
  for (const one of extras.stranded ?? []) {
    rows.push({kind:'stranded',card:one.card,title:`#${one.card} ${one.title}`,reason:strandedSentence(one.cause,one.agent)})
  }
  if (rows.length === 0 && (model.run?.needsYou || model.run?.state === 'stalled')) {
    rows.push({kind:'run',title:extras.run?.unrouted?.status ?? extras.run?.title ?? 'Review the Run',reason:null})
  }
  if (extras.needsSeat) rows.push({kind:'needs-seat',title:'This Team needs a seat',reason:null})
  if (rows.length === 0 && extras.needsYou) rows.push({kind:'board',title:'Review the Board',reason:null})
  return rows
}
