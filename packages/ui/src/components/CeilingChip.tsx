import type { SeatCeiling } from '@harnessdesk/protocol'

import { Chip } from '../design'
import { seatCeilingWords } from '../lib/agents'
import { ceilingTitle, ceilingTone } from '../lib/ceilings'

/**
 * A seat's ceiling and whether its runtime holds it, drawn one way everywhere.
 * `compact` is for a line it shares with a seat's name: "Edit · asked", which
 * still says nothing holds it, with the whole sentence on hover.
 */
export const CeilingChip = ({ ceiling, note, compact = false }: { readonly ceiling: SeatCeiling; readonly note?: string | null; readonly compact?: boolean }) => (
  <span
    className="inline-flex flex-none"
    title={ceilingTitle(ceiling, note)}
    data-ceiling={ceiling.level}
    data-hold={ceiling.hold}
  >
    <Chip
      tone={ceilingTone()}
    >{seatCeilingWords(ceiling, compact)}</Chip>
  </span>
)
