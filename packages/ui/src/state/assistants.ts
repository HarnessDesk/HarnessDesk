import type { AssistantMay, AssistantPermission, AssistantsState, HostMethodName, HostParams, HostResult, WireNotification } from '@harnessdesk/protocol'

interface AssistantsTransport {
  request<M extends HostMethodName>(method: M, params: HostParams<M>): Promise<HostResult<M>>
}
const none: AssistantsState = { assistants: [], asking: [], page: null, everyone: false }

/**
 * The assistants the person has answered, and the ones waiting for an answer,
 * as the window sees them. State and actions only: the host owns the record
 * and checks it on every call, and a refusal reaches the caller as its error.
 */
export const createAssistantsState = (transport: AssistantsTransport) => {
  /** Moves with every state the host pushes and every reset, so an answer already overtaken is not put back. */
  let revision = 0
  let state: AssistantsState = none
  const listeners = new Set<() => void>()
  const set = (next: AssistantsState) => { ++revision; state = next; for (const listener of listeners) listener() }
  const settle = async (action: Promise<AssistantsState>): Promise<void> => {
    const started = revision
    const next = await action
    if (started === revision) set(next)
  }
  const update = (id: string, permission: AssistantPermission, allowed: boolean) =>
    settle(transport.request('assistants/update', { id, permission, allowed }))
  return {
    get state(): AssistantsState { return state },
    reset(): void { set(none) },
    subscribe(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener) } },
    changed(notification: WireNotification): void { if (notification.method === 'assistants/changed') set(notification.params) },
    refresh: () => settle(transport.request('assistants/state', {})),
    allow: (id: string, may: Pick<AssistantMay, 'start' | 'settings'>) =>
      settle(transport.request('assistants/answer', { id, allow: true, start: may.start, settings: may.settings })),
    refuse: (id: string) => settle(transport.request('assistants/answer', { id, allow: false })),
    /** Only what the person changed, so a page left open never puts back what was taken away since. Without Read it may do nothing, which is one change at the host. */
    async set(id: string, changes: Partial<AssistantMay>): Promise<void> {
      if (changes.look === false) return update(id, 'look', false)
      for (const permission of ['look', 'start', 'settings'] as const) {
        const next = changes[permission], held = state.assistants.find(one => one.id === id)
        if (held && next !== undefined && held[permission] !== next) await update(id, permission, next)
      }
    },
    remove: (id: string) => settle(transport.request('assistants/remove', { id })),
    /** The page an assistant asked for is open, so it is not opened again. */
    pageOpened: (id: string) => settle(transport.request('assistants/pageOpened', { id })),
  }
}
