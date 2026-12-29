import { refuseOptionValue, type ConfigOption, type OptionValue, type Session } from '@harnessdesk/protocol'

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
  refused: (optionId: string, value: OptionValue) => string | null = () => null,
): S => {
  if (!kept || !session.options) return session
  const place = (option: ConfigOption): OptionValue | undefined => {
    if (!Object.hasOwn(kept, option.id)) return undefined
    const value = kept[option.id] as OptionValue
    return value === option.currentValue || refused(option.id, value) || refuseOptionValue(option, value) ? undefined : value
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
