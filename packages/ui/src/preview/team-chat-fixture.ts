import { runtimeId, type TeamActor, type TeamEntry } from '@harnessdesk/protocol'

/** A real room view with a repeatable conversation for checking history, wrapping and participant identity. */
export const teamChatFixture = (count: number, now: number): TeamEntry[] => {
  const implementer = { kind: 'agent', runtime: runtimeId('codex'), sessionId: 'overview-0', title: 'Implementation', nickname: 'Implementer' } as const
  const reviewer = { kind: 'agent', runtime: runtimeId('codex'), sessionId: 'overview-1', title: 'Review', nickname: 'Code reviewer' } as const
  const thread: Array<[TeamActor, string]> = [
    [{ kind: 'user' }, 'Can we safely retry checkout when the first request times out?'],
    [implementer, 'The client already sends an idempotency key. I can reuse that key for a single retry.'],
    [implementer, 'I’ll keep the retry inside the request helper so the cart stays visible.'],
    [reviewer, 'Please cover the case where the server processed the first request and only the response was lost.'],
    [implementer, 'Added that case. Both requests now resolve to the same order.'],
    [reviewer, 'The regression check passes. The change is ready for review.'],
  ]
  return Array.from({ length: count }, (_, i) => {
    const [from, text] = thread[i % thread.length]!
    return { kind: 'message', id: `chat-preview-${i}`, at: now - (count - i) * 30_000, from, text, state: 'delivered' }
  })
}
