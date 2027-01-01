/**
 * A Codex that keeps what is said to it, played by `fake-codex.mjs` on every thread while `FAKE_CODEX_RECORD` names a
 * folder. Each thread has one file there, written as the real one writes its own (0.173.0, seen in a rollout): the turns
 * under IDs of their own, the messages of both sides as they end, and no command. The next process reads it again.
 *
 * What was said decides what the agent does:
 *   "permission"   it asks to run a command; after a no it waits for the words that say why, then answers
 *   "slow"         it begins, waits for words added to the turn, then answers
 *   anything else  it answers `Heard: <words>`
 */
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const textOf = input => (input ?? []).filter(part => part.type === 'text' && !part.text.startsWith('<context ')).map(part => part.text).join(' ').trim()
const seconds = () => Math.floor(Date.now() / 1000)

export const scriptedRecord = ({ send, notify }, home = process.env['FAKE_CODEX_RECORD']) => {
  if (!home) return null
  const folder = join(home, 'sessions')
  mkdirSync(folder, { recursive: true })
  const pathOf = threadId => join(folder, `rollout-${threadId}.jsonl`)
  const keep = (threadId, entry) => appendFileSync(pathOf(threadId), `${JSON.stringify(entry)}\n`)
  const has = threadId => existsSync(pathOf(threadId))
  const turnsOf = threadId => {
    const turns = []
    for (const line of has(threadId) ? readFileSync(pathOf(threadId), 'utf8').split('\n').filter(Boolean) : []) {
      const entry = JSON.parse(line)
      if (entry.began) turns.push({ id: entry.began, items: [], itemsView: 'full', status: 'inProgress', error: null, startedAt: entry.at, completedAt: null, durationMs: null })
      else if (entry.item) turns.at(-1).items.push(entry.item)
      else if (entry.ended) turns[turns.length - 1] = { ...turns.at(-1), status: 'completed', completedAt: entry.at, durationMs: entry.durationMs }
    }
    return turns
  }
  /** What each running turn waits for: words added to it, or the answer to its question. */
  const steers = new Map(), answers = new Map()
  let request = 60_000
  const waitFor = (map, key, ms) => new Promise(resolve => {
    const timer = setTimeout(() => { map.delete(key); resolve(null) }, ms)
    map.set(key, value => { clearTimeout(timer); map.delete(key); resolve(value) })
  })
  const said = (threadId, turnId, item) => {
    notify('item/started', { threadId, turnId, item, startedAtMs: Date.now() })
    notify('item/completed', { threadId, turnId, item, completedAtMs: Date.now() })
    keep(threadId, { item })
  }
  const person = (threadId, turnId, input) => said(threadId, turnId, { type: 'userMessage', id: `${turnId}-item-${countOf(threadId)}`, clientId: null,
    content: input.map(part => part.type === 'text' ? { ...part, text_elements: part.text_elements ?? [] } : part) })
  const countOf = threadId => turnsOf(threadId).at(-1)?.items.length ?? 0
  const agent = (threadId, turnId, text, phase = 'final_answer') => said(threadId, turnId, { type: 'agentMessage', id: `${turnId}-item-${countOf(threadId)}`, text, phase, memoryCitation: null, delivery: null })
  const usage = turn => {
    const last = { totalTokens: 100 * turn, inputTokens: 90 * turn, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 10 * turn, reasoningOutputTokens: 0 }
    return { total: last, last, modelContextWindow: 272_000 }
  }
  return {
    has, turnsOf, pathOf,
    /** The words a conversation began with, its preview. */
    opening: threadId => { const first = turnsOf(threadId)[0]?.items[0]; return first ? textOf(first.content) : undefined },
    answered(message) {
      const waiter = answers.get(message.id)
      waiter?.(message)
      return !!waiter
    },
    steer(threadId, turnId, input) {
      person(threadId, turnId, input)
      steers.get(threadId)?.(textOf(input))
    },
    async turn(threadId, input, cwd, begin) {
      const number = turnsOf(threadId).length + 1, turnId = `${threadId}-turn-${randomUUID()}`, startedAt = seconds(), from = Date.now(), text = textOf(input)
      begin(turnId)
      notify('turn/started', { threadId, turn: { id: turnId, items: [], itemsView: 'full', status: 'inProgress', error: null, startedAt } })
      notify('thread/status/changed', { threadId, status: { type: 'active', activeFlags: [] } })
      keep(threadId, { began: turnId, at: startedAt })
      person(threadId, turnId, input)
      let heard = text
      if (/permission/i.test(text)) {
        agent(threadId, turnId, 'I need to look outside the project.', 'commentary')
        const command = 'ls -la /private/etc', id = ++request, itemId = `${turnId}-command`, commandActions = [{ type: 'listFiles', command, path: 'etc' }]
        const item = { type: 'commandExecution', id: itemId, command, cwd, processId: null, source: 'agent', status: 'inProgress', commandActions, aggregatedOutput: null, exitCode: null, durationMs: null }
        notify('item/started', { threadId, turnId, item, startedAtMs: Date.now() })
        const answer = waitFor(answers, id, 60_000)
        send({ id, method: 'item/commandExecution/requestApproval', params: { threadId, turnId, itemId, startedAtMs: Date.now(), reason: 'The folder is outside the project.', command, cwd, commandActions, availableDecisions: ['accept', 'acceptForSession', 'decline'] } })
        const declined = (await answer)?.result?.decision === 'decline'
        const why = declined ? waitFor(steers, threadId, 10_000) : null
        notify('item/completed', { threadId, turnId, item: { ...item, status: declined ? 'declined' : 'completed', ...(declined ? {} : { aggregatedOutput: 'hosts\n', exitCode: 0, durationMs: 5 }) }, completedAtMs: Date.now() })
        heard = (declined ? await why : 'yes') ?? 'no'
      } else if (/slow/i.test(text)) {
        const added = waitFor(steers, threadId, 10_000)
        agent(threadId, turnId, 'I began.', 'commentary')
        heard = await added ?? text
      }
      agent(threadId, turnId, `Heard: ${heard}`)
      notify('thread/tokenUsage/updated', { threadId, turnId, tokenUsage: usage(number) })
      const completedAt = seconds(), durationMs = Date.now() - from
      keep(threadId, { ended: turnId, at: completedAt, durationMs })
      notify('turn/completed', { threadId, turn: { id: turnId, items: [], itemsView: 'summary', status: 'completed', error: null, startedAt, completedAt, durationMs } })
      notify('thread/status/changed', { threadId, status: { type: 'idle' } })
    },
  }
}
