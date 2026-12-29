/**
 * A scripted model for a manager session, played by `fake-codex.mjs` on every ephemeral thread that is handed the desk's
 * tools. `FAKE_CODEX_MANAGER` names a JSON file: `{ "turns": [[step, …], …], "start": {…} }`, read again at each turn, so
 * a rig can change what the agent does next. `turns` counts across sessions of one process group through
 * `FAKE_CODEX_MANAGER_LOG`, the file that records what the agent was told and what its tools answered.
 *
 * Steps, played in order; a call waits for its answer before the next step:
 *   { "say": "words" }                the closing answer
 *   { "comment": "words" }            words on the way
 *   { "call": "tool", "input": {} }   one tool; an array under "calls" asks for several at once
 *   { "item": { … } }                 any thread item at all: something the agent did by itself
 *   { "ask": "method" }               any request to the client, an approval for instance
 *   { "fail": "usageLimitExceeded" }  the turn fails with that cause
 *   { "hang": true }                  nothing more happens
 *   { "tokens": [input, cached, output] }
 *   { "run": "shell line" }           really runs it in the thread's folder and shows it as a command (workers only)
 *   { "notice": { method, params } }  any notification; a `threadId` of "$" becomes this thread's
 *   { "early": [{ method, params }] } as the first step: notices sent before the start of the turn is answered
 *   { "refuse": "words" }             as the first step: the start is refused, and there is no turn
 *   { "raw": "text" }                a line that is no message, on its output and its log
 *   { "wait": ms }                    waits before the rest of the step; an interruption ends it
 */
/**
 * The same player on ordinary threads: `FAKE_CODEX_WORKER` names a JSON file, `[{ "match": "pattern", "steps": [step, …] }, …]`.
 * The first entry whose pattern is found in what the thread was told plays; one with no `match` plays for anything.
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'

export const scriptedWorker = wire => scriptedManager(wire, process.env['FAKE_CODEX_WORKER'], process.env['FAKE_CODEX_WORKER_LOG'] ?? null, true)
export const scriptedManager = ({ send, notify }, file = process.env['FAKE_CODEX_MANAGER'], ledger = process.env['FAKE_CODEX_MANAGER_LOG'], worker = false) => {
  if (!file) return null
  const log = entry => { if (ledger) appendFileSync(ledger, `${JSON.stringify(entry)}\n`) }
  const played = () => ledger && existsSync(ledger) ? readFileSync(ledger, 'utf8').split('\n').filter(line => line.includes('"event":"turn"')).length : local
  let local = 0, request = worker ? 80_000 : 70_000, turnNumber = 0
  const stopped = new Set()
  const waiting = new Map()
  const read = () => JSON.parse(readFileSync(file, 'utf8'))
  return {
    /** Overrides for the answer to `thread/start`, for an agent that does not take a limit. */
    started(threadId, params) {
      log({ event: 'thread', threadId, params, argv: process.argv.slice(2), env: Object.keys(process.env) })
      return read().start ?? {}
    },
    answered(message) {
      const waiter = waiting.get(message.id)
      if (!waiter) return false
      waiting.delete(message.id)
      log({ event: 'answer', id: message.id, result: message.result ?? null, error: message.error ?? null })
      waiter(message)
      return true
    },
    interrupted(threadId) { stopped.add(threadId); log({ event: 'interrupt', threadId }) },
    /** `begin` is told the turn's id before anything is said about it, and `cwd` is where a worker's commands run. */
    async turn(threadId, input, begin = () => {}, cwd = undefined, params = undefined) {
      const at = played()
      local++
      const text = input.map(part => part.text ?? '').join('\n'), turnId = `turn-${worker ? 'worker' : 'manager'}-${++turnNumber}`, script = worker ? read() : read().turns
      const steps = (worker ? script.find(one => !one.match || new RegExp(one.match, 'i').test(text))?.steps : script[Math.min(at, script.length - 1)]) ?? []
      stopped.delete(threadId)
      log({ event: 'turn', threadId, text, ...(worker ? { cwd } : { params }) })
      const placed = params => params.threadId === '$' ? { ...params, threadId } : params
      for (const one of steps[0]?.early ?? []) notify(one.method, placed(one.params))
      begin(turnId, steps[0]?.refuse)
      if (steps[0]?.refuse) return
      notify('turn/started', { threadId, turn: { id: turnId, items: [], itemsView: 'full', status: 'inProgress', error: null } })
      let count = 0
      const item = (value) => {
        notify('item/started', { threadId, turnId, item: value })
        notify('item/completed', { threadId, turnId, item: value })
      }
      const words = (text, phase) => item({ type: 'agentMessage', id: `${turnId}-${++count}`, text, phase, memoryCitation: null, moderation: null, delivery: null, questions: null })
      const call = ({ call: tool, input: args, namespace = 'hd_desk' }) => new Promise(resolve => {
        const id = ++request, callId = `call-${id}`
        waiting.set(id, resolve)
        notify('item/started', { threadId, turnId, item: { type: 'dynamicToolCall', id: callId, namespace, tool, arguments: args ?? {}, status: 'inProgress', contentItems: null, success: null, durationMs: null } })
        send({ id, method: 'item/tool/call', params: { threadId, turnId, callId, namespace, tool, arguments: args ?? {} } })
      })
      const end = (status, error = null) => notify('turn/completed', { threadId, turn: { id: turnId, items: [], itemsView: 'full', status, error } })
      for (const step of steps) {
        if (step.hang) return
        for (let left = step.wait ?? 0; left > 0 && !stopped.has(threadId); left -= 50) await new Promise(resolve => setTimeout(resolve, 50))
        if (stopped.has(threadId)) { end('interrupted'); return }
        if (step.say !== undefined) words(step.say, 'final_answer')
        if (step.comment !== undefined) words(step.comment, 'commentary')
        if (step.tokens) {
          const [inputTokens, cachedInputTokens, outputTokens] = step.tokens
          const total = { totalTokens: inputTokens + outputTokens, inputTokens, cachedInputTokens, cacheWriteInputTokens: 0, outputTokens, reasoningOutputTokens: 0 }
          notify('thread/tokenUsage/updated', { threadId, turnId, tokenUsage: { total, last: total, modelContextWindow: 272_000 } })
        }
        if (step.run && worker) {
          const command = { type: 'commandExecution', id: `${turnId}-${++count}`, command: `/bin/zsh -lc ${JSON.stringify(step.run)}`, cwd, processId: null, source: 'agent', status: 'inProgress', commandActions: [{ type: 'unknown', command: step.run }], aggregatedOutput: null, exitCode: null, durationMs: null }
          notify('item/started', { threadId, turnId, item: command })
          const ran = spawnSync('/bin/sh', ['-c', step.run], { cwd, encoding: 'utf8', timeout: 20_000 })
          notify('item/completed', { threadId, turnId, item: { ...command, status: ran.status === 0 ? 'completed' : 'failed', aggregatedOutput: `${ran.stdout}${ran.stderr}`, exitCode: ran.status ?? 1, durationMs: 20 } })
        }
        if (step.call) await call(step)
        if (step.calls) await Promise.all(step.calls.map(call))
        if (step.item) item(step.item)
        if (step.notice) notify(step.notice.method, placed(step.notice.params))
        if (step.raw) { process.stdout.write(`${step.raw}\n`); process.stderr.write(`${step.raw}\n`) }
        if (step.ask) await new Promise(resolve => { const id = ++request; waiting.set(id, resolve); send({ id, method: step.ask, params: { threadId, turnId, itemId: 'reached', ...step.params } }) })
        if (step.fail) { end('failed', { message: step.message ?? 'The turn could not finish.', codexErrorInfo: step.fail, additionalDetails: null, misalignment: null }); return }
      }
      end('completed')
    },
  }
}
