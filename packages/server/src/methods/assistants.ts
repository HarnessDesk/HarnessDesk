import type { MethodsUnder } from './context.js'

/** The window's side of the assistants: answer one that is asking, change what one may do, forget one. */
export const assistantMethods = {
  'assistants/state': ctx => ctx.assistants.state(),
  'assistants/answer': (ctx, params) => ctx.assistants.answer(params.id, params),
  'assistants/update': (ctx, params) => ctx.assistants.update(params.id, params.permission, params.allowed),
  'assistants/remove': (ctx, params) => ctx.assistants.remove(params.id),
} satisfies MethodsUnder<'assistants/'>
