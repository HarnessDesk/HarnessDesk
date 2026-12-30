/**
 * Whether a chat nobody named is given a name by its own agent after the first answer.
 *
 * Off, a chat keeps the short name made of the person's own words (`chatNameOf`), and no agent is asked anything.
 */
export const NAME_CHATS_PREFERENCE = 'nameChats'

/** The stored preference, read: on unless it was turned off. */
export const nameChatsOf = (preferences: Readonly<Record<string, unknown>>): boolean =>
  preferences[NAME_CHATS_PREFERENCE] !== false
