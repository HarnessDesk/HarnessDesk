import { Fragment } from 'react'
import type { ConfigOption } from '@harnessdesk/protocol'
import { ComposerTrack, Menu, MenuGroup, MenuItem, MenuNote, MenuSeparator, Popover, Text } from '../design'
import { optionsBySlot, speedInUse, type ComposerOptionSlot } from '../lib/composer-slots'
import { selectedChoice, riskTone } from '../lib/options'
import { PaneProvider, usePane, useSnapshot } from '../state/context'
import { ComposerOptionMenu, ModelControl, ModeControl, MoreControl, PermissionControl } from './ComposerControls'
import { BrandMark } from './BrandIcons'
import { AgentIcon, ModelIcon, ShieldIcon, SlidersIcon, ZapIcon } from './Icons'
import type { RoomMember } from './RoomComposer'

/** What an agent may do sits at the start of the row; what it runs on sits beside Send, as in a conversation's composer. */
const PLACES = { start: ['permissions', 'mode'], end: ['more', 'model'] } as const
const LABELS = { permissions: 'Permissions', mode: 'Mode', more: 'More', model: 'Model and reasoning' }
const CONTROLS = { permissions: PermissionControl, mode: ModeControl, more: MoreControl, model: ModelControl }
const ICONS = { permissions: ShieldIcon, mode: ZapIcon, more: SlidersIcon, model: ModelIcon }
const valueOf = (option: ConfigOption): string => option.category === '_speed'
  ? speedInUse(option) ?? ''
  : option.type === 'select'
  ? selectedChoice(option)?.label ?? option.currentValue
  : `${option.label}: ${option.currentValue ? 'On' : 'Off'}`

type Target = { readonly member: RoomMember; readonly session: unknown; readonly slots: Record<ComposerOptionSlot, readonly ConfigOption[]> }

/**
 * Why a member's setting cannot be changed from here: said of one member on
 * its row, of several under one heading, and of them all when nobody is left.
 */
type Refusal = { readonly one: string; readonly some: string; readonly all: string }
const same = (text: string): Refusal => ({ one: text, some: text, all: text })
const refusalOf = ({ member, session, slots }: Target, slot: ComposerOptionSlot): Refusal | null =>
  member.unavailable ? same(member.unavailable)
    : !member.peer.here ? { one: 'Restart this member to change settings.', some: 'Restart these members to change settings.', all: 'Restart these members to change settings.' }
    : !session ? same('Member settings haven\'t loaded yet.')
    : slots[slot].length > 0 ? null
    : slot === 'more' ? { one: 'This member has no additional setting.', some: 'These members have no additional setting.', all: 'No member has an additional setting.' }
    : { one: `This member has no ${slot} setting.`, some: `These members have no ${slot} setting.`, all: `No member has a ${slot} setting.` }

/** The same fixed composer slots, whose menus let each addressed member keep
 * its own declared choices and permission confirmations. The toolbar's gap
 * runs between the two places. */
export const RoomComposerOptions = ({ members, place }: { members: readonly RoomMember[]; place: keyof typeof PLACES }) => {
  const snapshot = useSnapshot()
  const pane = usePane()
  const targets = members.map((member) => {
    const session = snapshot.sessions.get(member.key)
    return { member, session, slots: optionsBySlot(session?.options) }
  })
  const summary = (slot: ComposerOptionSlot): string => {
    const values = targets.map((target) => target.slots[slot].map(valueOf).filter(Boolean).join(' · '))
    const settings = targets.map((target) => JSON.stringify(target.slots[slot].map((option) => [option.category ?? option.id, option.currentValue, valueOf(option)])))
    if (new Set(settings).size > 1) return 'Mixed'
    if (slot === 'more' || !values[0]) return LABELS[slot]
    if (slot === 'permissions' || slot === 'mode') {
      const first = targets[0]?.slots[slot][0]
      return first ? valueOf(first) : LABELS[slot]
    }
    return values[0]
  }
  return (
    <>
      {PLACES[place].map((slot) => {
        const Icon = ICONS[slot]
        const Control = CONTROLS[slot]
        return (
          <ComposerTrack key={slot} name={slot} contentSized={place === 'end'} fitted={place === 'end'} shrinkable={slot === 'model'}>
            <Popover
              fullWidth={place === 'start'} title={LABELS[slot]} drop="up" align={place === 'end' ? 'right' : 'left'}
              tone={slot === 'permissions' ? riskTone(targets.flatMap((target) => target.slots.permissions)) : 'calm'}
              label={<><Icon size={13} /><Text role="row" className="truncate" {...(slot === 'model' ? { 'data-composer-yields': '' } : {})}>{summary(slot)}</Text></>}
             icons="all">
              {close => {
                const rows = targets.map((target) => ({ ...target, refusal: refusalOf(target, slot) }))
                // Members that can be changed come first. The rest follow under their reason, said once for all it refuses.
                const open = rows.filter((row) => !row.refusal)
                const refused = new Map<string, typeof rows>()
                for (const row of rows) if (row.refusal) refused.set(row.refusal.one, [...refused.get(row.refusal.one) ?? [], row])
                const row = ({ member, slots, refusal }: (typeof rows)[number]) => (
                  <div key={member.key} data-option-target={member.key}>
                    {refusal ? <MenuItem
                      icon={member.brand ? <BrandMark brand={member.brand} size={14} /> : <AgentIcon size={14} />}
                      label={<span title={member.peer.nickname}>{member.displayName ?? member.peer.nickname}</span>} title={member.peer.nickname}
                      disabled={refusal.one} onSelect={() => {}} /> :
                      <PaneProvider scope={{
                        paneId: `${pane?.paneId ?? 'room'}:options:${member.key}`,
                        view: { kind: 'conversation', session: member.key },
                        sessionKey: member.key,
                      }}>
                        <ComposerOptionMenu label={member.displayName ?? member.peer.nickname} title={member.peer.nickname}
                          icon={member.brand ? <BrandMark brand={member.brand} size={14} /> : <AgentIcon size={14} />}
                          value={slot === 'permissions' || slot === 'mode' ? valueOf(slots[slot][0]!) : slot === 'more' && slots[slot].length > 1 ? `${slots[slot].length} settings` : slots[slot].map(valueOf).filter(Boolean).join(' · ')}
                          valueTitle={slots[slot].map(valueOf).filter(Boolean).join(' · ')}>
                          <Control />
                        </ComposerOptionMenu>
                      </PaneProvider>}
                  </div>
                )
                return (
                  <Menu close={close}>
                    {targets.length === 0 && <MenuNote>Choose a member to read its settings.</MenuNote>}
                    {open.map(row)}
                    {[...refused].map(([reason, group], index) => <Fragment key={reason}>
                      {(open.length > 0 || index > 0) && <MenuSeparator />}
                      <MenuGroup refusal={group.length > 1 ? group.length === targets.length ? group[0]!.refusal!.all : group[0]!.refusal!.some : null}>
                        {group.map(row)}
                      </MenuGroup>
                    </Fragment>)}
                  </Menu>
                )
              }}
            </Popover>
          </ComposerTrack>
        )
      })}
    </>
  )
}
