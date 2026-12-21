import type { ReactNode } from 'react'
import { ListRow } from '../ui/list-row'
import { ListRows } from '../ui/list-row'
import { Chip, Text } from './Settings'
import { Menu, MenuGroup, MenuItem, MenuToggle, MenuSeparator } from './Menu'
import { Popover } from './Popover'
import { CheckAllIcon, ClockIcon, CommentIcon, MoreIcon, MessageOffIcon, SessionIcon, SideBySideIcon, TrashIcon } from '../../components/Icons'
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
  /** A reason of Remove from Team's own, shown on its row. */
  readonly removeRefusal?: string
}
export const SeatList = ({ rows }: { rows: readonly SeatListRow[] }) => <ListRows surface="panel">{rows.map(one => <ListRow
  key={one.id} size="sm" role="group" aria-label={`${one.context ?? one.name} · ${one.state}`} selected={one.selected} interactive={!one.refusal} onClick={event => {
    if (!one.refusal && !(event.target as Element).closest('button')) one.open()
  }} title={<span title={one.refusal ?? one.context ?? one.name}>{one.name}</span>} wrapSubtitle={Boolean(one.refusal || one.wrapDetail)} subtitle={<Text role="meta" title={one.detail || undefined}>{one.detail}{one.refusal ? ` · ${one.refusal}` : ''}</Text>} lead={one.mark}
  trail={<><Chip tone="neutral">{one.state}</Chip><Popover title={`Actions for ${one.name}`} label={<MoreIcon />} icons="all" triggerVariant={{ variant: 'ghost', size: 'icon-sm' }} triggerEdge="end">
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
          <MenuSeparator /><MenuItem icon={<TrashIcon size={16} />} label="Remove from Team" danger disabled={one.removeRefusal} onSelect={() => { one.remove(); close() }} />
        </MenuGroup>
      </MenuGroup>
    </Menu>}
  </Popover></>} />)}</ListRows>
