import type { MethodsUnder } from './context.js'

/**
 * What a paired phone asks of plugins' cards (`phone-cards.ts`, `docs/phone-cards.md`): the list, one card, a piece
 * of an artifact a card shows, a press and the answer to the question a press may bring, and the notes plugins sent with
 * each phone's mutes (`phone-notes.ts`). The link's policy gives each its tier: reading, and muting a plugin's notes
 * on the phone that asks, is `read`; a press is `run`; an answer is `answer`.
 */
export const phoneCardMethods = {
  'phone/cards/list': (ctx, params) => ctx.phoneCards.list(params),
  'phone/cards/read': (ctx, params) => ctx.phoneCards.read(params),
  'phone/cards/media': (ctx, params) => ctx.phoneCards.media(params),
  'phone/cards/press': (ctx, params) => ctx.phoneCards.press(params),
  'phone/cards/answer': (ctx, params) => ctx.phoneCards.answer(params),
  'phone/cards/notes': (ctx, params) => ctx.phoneNotes.notes(params),
  'phone/cards/mute': (ctx, params) => ctx.phoneNotes.mute(params),
} satisfies MethodsUnder<'phone/cards/'>
