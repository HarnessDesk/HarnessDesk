import { refuseOptionValue, type ConfigOption, type OptionValue, type Session } from '@harnessdesk/protocol'

import { isSwitchPermission } from './switch-permissions.js'

const RISK: Readonly<Record<string, number>> = { elevated: 1, high: 2 }

/** What putting a kept value back would do to how much the agent may do, compared with the value its control holds now. */
export type Widening = 'wider' | 'notWider' | 'unknown'

/**
 * Whether `value` would let the agent do more than the value its permission control holds now, as far as the control
 * says: leaving its planning mode is wider and going to it is not; then the adapter's own order from careful to wide,
 * where both values are in it; then the marks on its choices, where they differ. Anything else cannot be told, and
 * `unknown` is never read as "not wider".
 *
 * It is asked of a pick kept in a file, when a conversation is opened after the app started again. The agent may have
 * been made more careful since, in its own window, and the file cannot know. So what the file holds is put back only
 * where that is known to leave the conversation as careful as its agent brought it back, or more; a wider one is left
 * as it came back; one that cannot be told is put to the person (`UnplacedPicks`).
 *
 * `permission` is whether the control is one: by what it is, or by the pick having been kept as one (a control with
 * the id `mode` and no category is one).
 */
export const widening = (option: ConfigOption, value: OptionValue, permission: boolean = isSwitchPermission(option)): Widening => {
  if (value === option.currentValue) return 'notWider'
  if (option.type === 'boolean') return option.category === '_permissions' && value === true ? 'wider' : 'notWider'
  if (!permission) return 'notWider'
  if (typeof value !== 'string') return 'unknown'
  const plan = option.collaboration?.planValue
  if (plan !== undefined && value === plan) return 'notWider'
  if (plan !== undefined && option.currentValue === plan) return 'wider'
  const order = option.carefulOrder
  if (order?.includes(value) && order.includes(option.currentValue)) return order.indexOf(value) > order.indexOf(option.currentValue) ? 'wider' : 'notWider'
  const risk = (one: string): number => RISK[option.choices.find(choice => choice.value === one)?.risk ?? ''] ?? 0
  return risk(value) > risk(option.currentValue) ? 'wider' : risk(value) < risk(option.currentValue) ? 'notWider' : 'unknown'
}

/**
 * A control as it is now, standing where `was` stood, to judge `value` against (`widening`). A model can change the
 * list, so either value may be in one of the two only: its mark is in that one.
 */
export const standingAt = (now: ConfigOption, was: ConfigOption, value: OptionValue): ConfigOption => {
  if (now.type !== 'select' || was.type !== 'select') return { ...now, currentValue: was.currentValue } as ConfigOption
  const order = [now.carefulOrder, was.carefulOrder].find(one => one?.includes(was.currentValue) && one.includes(String(value)))
  return { ...now, currentValue: was.currentValue, ...(order ? { carefulOrder: order } : {}),
    choices: [...now.choices, ...was.choices.filter(one => !now.choices.some(choice => choice.value === one.value))] }
}

/** A kept pick as its control takes it: the file holds words, and a switch is on or off. */
export const keptValue = (option: ConfigOption | undefined, value: unknown): unknown =>
  option?.type === 'boolean' && (value === 'true' || value === 'false') ? value === 'true' : value

/**
 * A conversation read while the desk holds no handle of it, said as its next
 * message will run.
 *
 * Reading one loads it in its agent (ACP has no other read), and a load answers
 * with what the agent starts a conversation on: its own default, a model named
 * in its own settings, the model of the last answer. None of those is what the
 * person chose here, and the open that comes before a message puts the choice
 * back (`#restoreRestedPicks`). So a read said one model and the message ran on
 * another: a chat on a small model was named as the large one from the moment
 * its handle was let go until somebody opened it to work (D118).
 *
 * `kept` is what that open will put back, by option id. A kept value the load
 * still offers is the conversation's; one it no longer offers is left as the
 * load answered it, which is what the open will leave it on, and say. An effort
 * the load does not offer while the model is another than the one it answered
 * cannot be known until the agent is on that model: no control is shown for it,
 * which is better than a level that is not the one a message would run at.
 */
export const withKeptPicks = <S extends Pick<Session, 'settings' | 'options'>>(
  session: S,
  kept: Readonly<Record<string, unknown>> | undefined,
  refused: (option: ConfigOption, value: OptionValue) => string | null | boolean = () => null,
): S => {
  if (!kept || !session.options) return session
  const place = (option: ConfigOption): OptionValue | undefined => {
    if (!Object.hasOwn(kept, option.id)) return undefined
    const value = keptValue(option, kept[option.id]) as OptionValue
    return value === option.currentValue || refused(option, value) || refuseOptionValue(option, value) ? undefined : value
  }
  const isModel = (option: ConfigOption): boolean => option.id === 'model' || option.category === 'model'
  const modelMoves = session.options.some(option => isModel(option) && place(option) !== undefined)
  let model: string | undefined
  let changed = false
  const options = session.options.flatMap((option): ConfigOption[] => {
    const value = place(option)
    if (value === undefined) {
      const unknown = modelMoves && option.category === 'thought_level' && Object.hasOwn(kept, option.id) && kept[option.id] !== option.currentValue
      if (unknown) changed = true
      return unknown ? [] : [option]
    }
    changed = true
    if (option.id === 'model' && typeof value === 'string') model = value
    return [{ ...option, currentValue: value } as ConfigOption]
  })
  if (!changed) return session
  return { ...session, options, ...(model !== undefined && session.settings ? { settings: { ...session.settings, model } } : {}) }
}

/**
 * Whether a control stands on `value`. A name that stands for another model can be answered with that one, or the other way
 * round. `from` is the control as it was when the value was chosen: a list that came with the answer can leave the name out.
 */
export const standsOn = (option: ConfigOption, value: unknown, from: ConfigOption = option): boolean => option.currentValue === value ||
  [option, from].some(one => one.type === 'select' && one.choices.some(({ value: name, aliasOf }) => aliasOf !== undefined &&
    (name === value && aliasOf === option.currentValue || name === option.currentValue && aliasOf === value)))

/** What an open could not put back of a conversation's kept picks, and has not been settled since (`Host`'s `#unplacedPicks`). */
export interface UnplacedPicks {
  /**
   * By option id: the permission the desk kept, which stays the one in its file while the hold stands. `gone`: the control itself is no longer there.
   * With a `category` it is no permission but the model or the effort, which the agent said yes to and is not on, and `from` is that control as it was then.
   * `now` is what it stood on when it was last looked at (`settleRun`), and is left out for an effort that is right for now. Their `words` only open the sentence they share.
   */
  readonly permissions: Map<string, { readonly words: string; readonly value: string; readonly label?: string; readonly gone: boolean; readonly category?: 'model' | 'thought_level'; readonly from?: ConfigOption; readonly now?: string }>
  /** The person has been told: by a message of their own that was refused, or by the queue that stopped with the words. The next message they send themselves goes. */
  said?: boolean
  /** The words were put in the conversation, for a refused message that no person saw refused. */
  noticed?: boolean
}

/**
 * Ends what a hold says of a model or an effort: one the agent is on after all, or one the person chose since. An effort is
 * its model's, so it stays held until that one is in place, and goes with it where that one no longer has it.
 */
export const settleRun = (held: UnplacedPicks, options: readonly ConfigOption[], chose?: ConfigOption): void => {
  for (const [id, one] of held.permissions) {
    if (!one.category) continue
    const now = options.find(option => option.id === id), right = now && standsOn(now, one.value, one.from)
    if (chose && (chose.id === id || chose.id === 'model' || chose.category === 'model') ||
      (one.category === 'model' ? right : (right || !now || now.type === 'select' && !now.choices.some(choice => choice.value === one.value)) &&
        ![...held.permissions.values()].some(other => other.category === 'model'))) held.permissions.delete(id)
    else held.permissions.set(id, { ...one, now: right ? undefined : now?.type === 'select' ? now.choices.find(choice => choice.value === now.currentValue)?.label ?? now.currentValue : '' })
  }
}

/** A hold in words: one sentence for each permission, and the model and the effort together. */
export const unplacedWords = (held: UnplacedPicks): string => {
  const all = [...held.permissions.values()], run = all.filter(one => one.now !== undefined), now = run.flatMap(one => one.now || []).join(', ')
  return [...all.filter(one => !one.category).map(one => one.words), ...run.slice(0, 1).map(one =>
    `${one.words} ${[...new Set(run.map(each => each.category === 'model' ? 'model' : 'effort'))].join(' and the ')} this conversation was on (${run.map(each => each.label ?? each.value).join(', ')}).${now && ` It is on ${now} now.`}`)].join(' ')
}
