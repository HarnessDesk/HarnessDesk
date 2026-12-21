import type { ConfigOption } from '@harnessdesk/protocol'
import { ComposerTrack, Menu, MenuGroup, MenuItem, MenuNote, Popover, Text } from '../design'
import { optionsBySlot, speedInUse, type ComposerOptionSlot } from '../lib/composer-slots'
import { selectedChoice, riskTone } from '../lib/options'
import { PaneProvider, usePane, useSnapshot } from '../state/context'
import { ComposerOptionMenu, ModelControl, ModeControl, MoreControl, PermissionControl } from './ComposerControls'
import { BrandMark } from './BrandIcons'
import { AgentIcon, ModelIcon, ShieldIcon, SlidersIcon, ZapIcon } from './Icons'
import type { RoomMember } from './RoomComposer'

const SLOTS = ['permissions', 'mode', 'more', 'model'] as const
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
 * its row, and of them all at once when every member is refused for it.
 */
const refusalOf = ({ member, session, slots }: Target, slot: ComposerOptionSlot): { readonly one: string; readonly all: string } | null =>
  member.unavailable ? { one: member.unavailable, all: member.unavailable }
    : !member.peer.here ? { one: 'Restart this member to change settings.', all: 'Restart these members to change settings.' }
    : !session ? { one: 'Member settings haven\'t loaded yet.', all: 'Member settings haven\'t loaded yet.' }
    : slots[slot].length > 0 ? null
    : slot === 'more' ? { one: 'This member has no additional setting.', all: 'No member has an additional setting.' }
    : { one: `This member has no ${slot} setting.`, all: `No member has a ${slot} setting.` }

/** The same fixed composer slots, whose menus let each addressed member keep
 * its own declared choices and permission confirmations. */
export const RoomComposerOptions = ({ members }: { members: readonly RoomMember[] }) => {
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
      {SLOTS.map((slot) => {
        const Icon = ICONS[slot]
        const Control = CONTROLS[slot]
        return (
          <ComposerTrack key={slot} name={slot}>
            <Popover
              fullWidth title={LABELS[slot]} drop="up" align="left"
              tone={slot === 'permissions' ? riskTone(targets.flatMap((target) => target.slots.permissions)) : 'calm'}
              label={<><Icon size={13} /><Text role="row" className="truncate">{summary(slot)}</Text></>}
             icons="all">
              {close => {
                const refusals = targets.map((target) => refusalOf(target, slot))
                // Every member refused for the same reason: the menu says it once, not on each row.
                const shared = refusals.length > 1 && refusals.every((one) => one && one.one === refusals[0]!.one) ? refusals[0]!.all : null
                return (
                  <Menu close={close}>
                    {targets.length === 0 && <MenuNote>Choose a member to read its settings.</MenuNote>}
                    <MenuGroup refusal={shared}>
                      {targets.map(({ member, slots }, index) => {
                        const refusal = refusals[index]
                        return (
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
                      })}
                    </MenuGroup>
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
