import type { AssistantMay, AssistantPermission, AssistantsState, HarnessDeskAccountStatus } from '@harnessdesk/protocol'

/** Placeholder-named, as any program may call itself: a name is only what it says. */
export const ASSISTANT_NAME = 'example-client'
const MAY: AssistantMay = { look: true, start: false, settings: false }

/** Four who have asked: two that may start work or only read here, one the person turned away, and one that came through the account. */
export const assistantsFixture = (now: number): AssistantsState => ({
  everyone: false, page: null,
  assistants: [
    { id: 'a1', name: ASSISTANT_NAME, where: 'this-computer', account: null, look: true, start: true, settings: false, asked: ['look', 'start'], decidedAt: now - 86_400_000, lastUsedAt: now - 600_000 },
    { id: 'a2', name: 'notes-helper', where: 'this-computer', account: null, look: true, start: false, settings: false, asked: ['look'], decidedAt: now - 3_600_000, lastUsedAt: null },
    { id: 'a3', name: 'build-watcher', where: 'this-computer', account: null, look: false, start: false, settings: false, asked: ['look'], decidedAt: now - 3 * 86_400_000, lastUsedAt: null },
    { id: 'a4', name: 'Example Assistant', where: 'account', account: null, look: true, start: false, settings: false, asked: ['look'], decidedAt: now - 7_200_000, lastUsedAt: now - 120_000 },
  ],
  asking: [],
})

/** One asking: for the first time, or for more than it already has. */
export const assistantAskFixture = (now: number, more = false): AssistantsState => ({
  everyone: false, page: null, assistants: [],
  asking: [{ id: 'ask-1', name: ASSISTANT_NAME, where: 'this-computer', needs: ['look', 'start'], may: more ? MAY : null, askedAt: now }],
})

/** One connecting through the account, which asks to read and may do less than one here. */
export const assistantAccountAskFixture = (now: number): AssistantsState => ({
  everyone: false, page: null, assistants: [],
  asking: [{ id: 'ask-2', name: 'Example Assistant', where: 'account', needs: ['look'], may: null, askedAt: now }],
})

/** Signed in to an account service that makes codes for assistants: only then is there a row to connect one. */
export const accountWithAssistants: HarnessDeskAccountStatus = {
  status: 'signedIn', account: { id: 'account-jane', nickname: null, name: 'Jane Doe', email: 'jane@example.com', pictureUrl: null },
  desk: { name: 'Studio', reachable: true }, phones: [], assistants: true,
}

/** An allowed assistant that asked for a folder nobody has added yet. */
export const assistantProjectFixture = (now: number): AssistantsState => ({
  ...assistantsFixture(now), page: { id: 'page-1', page: 'addProject', folder: { path: '/Users/dev/projects/example-app' } },
})

/** What the host would hold after each call, without its rules: enough to press every control in a frame. */
export const answerAssistants = (state: AssistantsState, method: string, params?: unknown): AssistantsState => {
  if (method === 'assistants/answer') {
    const { id, allow, start = false, settings = false } = params as { id: string; allow: boolean; start?: boolean; settings?: boolean }
    const ask = state.asking.find(one => one.id === id)
    if (!ask) return state
    const may = allow ? { look: true, start, settings } : ask.may ?? { look: false, start: false, settings: false }
    return { ...state, asking: state.asking.filter(one => one !== ask), assistants: [...state.assistants.filter(one => one.name !== ask.name),
      { id: `allowed-${id}`, name: ask.name, where: ask.where, account: null, ...may, asked: ask.needs, decidedAt: ask.askedAt, lastUsedAt: null }] }
  }
  if (method === 'assistants/update') {
    const { id, permission, allowed } = params as { id: string; permission: AssistantPermission; allowed: boolean }
    return { ...state, assistants: state.assistants.map(one => one.id !== id ? one
      : permission === 'look' && !allowed ? { ...one, look: false, start: false, settings: false } : { ...one, [permission]: allowed }) }
  }
  if (method === 'assistants/pageOpened') return { ...state, page: null }
  if (method === 'assistants/remove') return { ...state, assistants: state.assistants.filter(one => one.id !== (params as { id: string }).id) }
  return state
}
