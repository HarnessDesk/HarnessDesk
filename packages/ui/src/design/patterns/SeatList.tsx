import type { ReactNode } from 'react'
import { ListRow } from '../ui/list-row'
import { ListRows } from '../ui/list-row'
import { StateMark } from '../ui/state-mark'
import { Text } from './Settings'
import { Menu, MenuGroup, MenuItem, MenuToggle, MenuSeparator } from './Menu'
import { Popover } from './Popover'
import { CheckAllIcon, ClockIcon, CommentIcon, MoreIcon, MessageOffIcon, SessionIcon, SideBySideIcon, StopIcon, TrashIcon } from '../../components/Icons'
export interface SeatListRow {
  readonly id: string
  readonly selected?: boolean
  readonly name: string
  readonly mark?: ReactNode
  readonly detail: string
  readonly wrapDetail?: boolean
  /** The complete Seat identity and current work, available without expanding the row. */
  readonly context?: string
  readonly state: string
  readonly open: () => void
  readonly watch: () => void
  readonly message: () => void
  readonly inbound: 'accept' | 'hold' | 'refuse'
  readonly setInbound: (mode: 'accept' | 'hold' | 'refuse') => void
  /** Asks to end the Seat's turn and close it; its conversation stays. None for a Seat that has stopped: its row is left out. */
  readonly stop?: () => void
  readonly remove: () => void
  /** Refuses every action, opening the conversation too; the menu says it once. */
  readonly refusal?: string
  /**
   * Refuses every action but opening the conversation — a stopped Seat, a
   * wrapped Team — for one reason the menu says once, above those rows.
   */
  readonly actionsRefusal?: string
  /** A reason of Watch beside's own, shown on its row. */
  readonly watchRefusal?: string
  /** A reason of Message's own, shown on its row. */
  readonly messageRefusal?: string
  /** Why this Seat can be neither stopped nor removed, said once above the two rows. */
  readonly removeRefusal?: string
}
/* The menu comes with the pointer or the keyboard; at rest the state stands at the row's end. Words that wrap stand
   below that line, under the name and as wide as the row: beside it they would wrap again as the menu came, the
   row would grow, and the next one would move out from under a press. */
const ACTIONS = 'ms-(--hd-space-2) inline-flex shrink-0 justify-end [@media(hover:hover)]:ms-0 [@media(hover:hover)]:w-0 [@media(hover:hover)]:overflow-hidden group-hover/seat:ms-(--hd-space-2) group-focus-within/seat:ms-(--hd-space-2) has-[[aria-expanded=true]]:ms-(--hd-space-2) group-hover/seat:w-auto group-hover/seat:overflow-visible group-focus-within/seat:w-auto group-focus-within/seat:overflow-visible has-[[aria-expanded=true]]:w-auto has-[[aria-expanded=true]]:overflow-visible'
export const SeatList = ({ rows }: { rows: readonly SeatListRow[] }) => <ListRows surface="panel">{rows.map(one => <ListRow
  key={one.id} size="sm" className="group/seat" role="group" aria-label={`${one.context ?? one.name} · ${one.state}`} selected={one.selected} interactive={!one.refusal} onClick={event => {
    if (!one.refusal && !(event.target as Element).closest('button')) one.open()
  }} title={<span title={one.refusal ?? one.context ?? one.name}>{one.name}</span>} wrapSubtitle={Boolean(one.refusal || one.wrapDetail)} subtitleLayout={one.refusal || one.wrapDetail ? 'below' : 'inline'} subtitle={!one.detail && !one.refusal ? undefined : <Text role="meta" title={one.detail || undefined}>{one.detail}{one.refusal ? ` · ${one.refusal}` : ''}</Text>} lead={one.mark}
  trail={<span className="flex items-center"><StateMark>{one.state}</StateMark><span data-edge-pull-slot="" className={ACTIONS}><Popover title={`Actions for ${one.name}`} label={<MoreIcon />} icons="all" triggerVariant={{ variant: 'muted', size: 'icon-xs' }} triggerEdge="end">
    {close => <Menu close={close}>
      <MenuGroup refusal={one.refusal}>
        <MenuItem icon={<SessionIcon size={16} />} label="Open conversation" onSelect={() => { one.open(); close() }} />
        <MenuGroup refusal={one.actionsRefusal}>
          <MenuItem icon={<SideBySideIcon size={16} />} label="Watch beside" disabled={one.watchRefusal} onSelect={() => { one.watch(); close() }} />
          <MenuItem icon={<CommentIcon size={16} />} label="Message" disabled={one.messageRefusal} onSelect={() => { one.message(); close() }} />
          <MenuSeparator />
          {(['accept', 'hold', 'refuse'] as const).map(mode => <MenuToggle key={mode}
            icon={mode === 'accept' ? <CheckAllIcon size={16} /> : mode === 'hold' ? <ClockIcon size={16} /> : <MessageOffIcon size={16} />}
            label={{ accept: 'Accept messages', hold: 'Hold messages', refuse: 'Refuse messages' }[mode]}
            checked={one.inbound === mode} onChange={() => { one.setInbound(mode); close() }} />)}
          <MenuSeparator />
          <MenuGroup refusal={one.removeRefusal}>
            {one.stop && <MenuItem icon={<StopIcon size={16} />} label="Stop this seat…" onSelect={() => { one.stop?.(); close() }} />}
            <MenuItem icon={<TrashIcon size={16} />} label="Remove from Team" danger onSelect={() => { one.remove(); close() }} />
          </MenuGroup>
        </MenuGroup>
      </MenuGroup>
    </Menu>}
  </Popover></span></span>} />)}</ListRows>
