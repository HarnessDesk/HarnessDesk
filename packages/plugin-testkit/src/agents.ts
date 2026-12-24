import type { AgentsEngine, AskAnswer, AskInput, AgentsScope } from '@harnessdesk/cordis-host'
import { runtimeId, sessionId, type ContributionId, type ScopeQuery, type ToolResult } from '@harnessdesk/protocol'

// ------------------------------------------------------------------ an agent that calls the plugin

/** One tool call an agent made, and what it got back. */
export interface ToolCallRecord {
  readonly tool: string
  readonly args: unknown
  readonly result: ToolResult
}

/** What a step of a tape expects back. Left out, any answer does. */
export interface TapeExpectation {
  readonly ok: boolean
  /** The result's text, exactly (an `ok` answer). */
  readonly text?: string
  /** The refusal or failure, exactly (an answer that is not `ok`). */
  readonly error?: string
}

/** One recorded tool call: what the agent asked for, and what it got the time it was recorded. */
export interface TapeStep {
  readonly tool: string
  readonly args?: unknown
  readonly expect?: TapeExpectation
}

/**
 * A sitting's tool calls, recorded once and replayed: JSON, so it can sit
 * beside a test as a file. `KitAgent.tape()` writes one from what an agent
 * did; `KitAgent.replay` runs one again and says where the answers moved.
 */
export interface AgentTape {
  readonly steps: readonly TapeStep[]
}

/** What a replay did, and every step whose answer is not the recorded one. */
export interface Replay {
  readonly transcript: readonly ToolCallRecord[]
  readonly differences: readonly string[]
}

/** The host side a scripted agent calls through: what an adapter holds. */
export interface ToolPath {
  readonly handlesToolHooks?: true
  list(kind: 'tool', scope: ScopeQuery): readonly { readonly id: ContributionId; readonly name: string }[]
  runHooks(invocation: { event: 'preToolUse' | 'postToolUse'; toolName: string; arguments: unknown; result?: ToolResult; scope: ScopeQuery }): Promise<{ decision: string; reason?: string }>
  invokeTool(id: ContributionId, args: unknown, scope: ScopeQuery): Promise<ToolResult>
}

/** A result's text parts, joined by line; for a refusal, its error. */
export const resultText = (result: ToolResult): string =>
  result.ok ? result.content.map((part) => (part.type === 'text' ? part.text : '')).join('\n') : result.error

/** One tool call as the desk makes it: the hooks before it, which may refuse it, the tool, and the hooks after it. */
export const callThroughHooks = async (path: ToolPath, tool: { readonly id: ContributionId; readonly name: string }, args: unknown, scope: ScopeQuery): Promise<ToolResult> => {
  if (path.handlesToolHooks) return path.invokeTool(tool.id, args, scope)
  const verdict = await path.runHooks({ event: 'preToolUse', toolName: tool.name, arguments: args, scope })
  if (verdict.decision !== 'allow') {
    return { ok: false, error: verdict.decision === 'ask' ? `The person did not allow ${tool.name}.` : verdict.reason ?? 'Refused by a hook.' }
  }
  const result = await path.invokeTool(tool.id, args, scope)
  // An adapter does not wait for these; a test does, so it can read what they did.
  await path.runHooks({ event: 'postToolUse', toolName: tool.name, arguments: args, result, scope })
  return result
}

/**
 * An agent in a conversation, scripted: it calls a plugin's tools the way an
 * adapter does for a real agent's call. The tool is found by name in the
 * registry as it is now, the plugins' `preToolUse` hooks may refuse it, the
 * call goes to the plugin's process through the host (and its consent), and
 * `postToolUse` hooks hear the result.
 */
export class KitAgent {
  readonly transcript: ToolCallRecord[] = []
  readonly scope: ScopeQuery

  constructor(readonly path: ToolPath, scope: { runtime: string; session: string; workspaceRoot: string }) {
    this.scope = { runtime: runtimeId(scope.runtime), sessionId: sessionId(scope.session), workspaceRoot: scope.workspaceRoot }
  }

  async call(tool: string, args: unknown = {}): Promise<ToolResult> {
    const result = await this.#call(tool, args)
    this.transcript.push({ tool, args, result })
    return result
  }

  async #call(tool: string, args: unknown): Promise<ToolResult> {
    const found = this.path.list('tool', this.scope).find((entry) => entry.name === tool)
    if (!found) return { ok: false, error: `${tool} is not a tool any loaded plugin offers in this conversation.` }
    return callThroughHooks(this.path, found, args, this.scope)
  }

  /** What this agent did, as a tape that expects the same answers again. */
  tape(): AgentTape {
    return {
      steps: this.transcript.map(({ tool, args, result }) => ({
        tool,
        args,
        expect: result.ok ? { ok: true, text: resultText(result) } : { ok: false, error: result.error },
      })),
    }
  }

  /** Runs a tape's calls in order, and says which answers are not the ones it recorded. */
  async replay(tape: AgentTape): Promise<Replay> {
    const transcript: ToolCallRecord[] = []
    const differences: string[] = []
    for (const [index, step] of tape.steps.entries()) {
      const result = await this.call(step.tool, step.args ?? {})
      transcript.push({ tool: step.tool, args: step.args ?? {}, result })
      const expect = step.expect
      if (!expect) continue
      const where = `step ${index + 1} (${step.tool})`
      if (result.ok !== expect.ok) {
        differences.push(`${where}: expected ${expect.ok ? 'an answer' : 'a refusal'}, got ${result.ok ? 'an answer' : 'a refusal'}: ${resultText(result)}`)
      } else if (result.ok && expect.text !== undefined && resultText(result) !== expect.text) {
        differences.push(`${where}: the text is not the recorded one.\n  recorded: ${expect.text}\n  now:      ${resultText(result)}`)
      } else if (!result.ok && expect.error !== undefined && result.error !== expect.error) {
        differences.push(`${where}: the refusal is not the recorded one.\n  recorded: ${expect.error}\n  now:      ${result.error}`)
      }
    }
    return { transcript, differences }
  }
}

// ------------------------------------------------------------------ agents a plugin asks

/** One recorded answer to `ctx.agents.ask`. */
export interface AskTapeEntry {
  /** The agent the plugin is expected to ask. Left out, any. */
  readonly agent?: string
  /** Text the question is expected to contain. Left out, any. */
  readonly question?: string
  readonly text: string
  /** The name the answer is said to come from. The asked agent's id when left out. */
  readonly agentName?: string
}

/**
 * How `ctx.agents.ask` is answered: recorded answers replayed in order, or a
 * function. An ask the script did not expect is refused, and listed with the
 * reason in `Kit.asks`.
 */
export type AskScript = readonly AskTapeEntry[] | ((input: AskInput) => string | AskTapeEntry | Promise<string | AskTapeEntry>)

/** One ask a plugin made, and what came of it. */
export interface AskRecord {
  readonly input: AskInput
  readonly scope: AgentsScope
  readonly answer: AskAnswer | null
  /** Why it was refused, when it was. */
  readonly refused?: string
}

/** The agents plane, scripted: what answers a plugin's `ctx.agents.ask`. */
export class ScriptedAgents implements AgentsEngine {
  readonly asks: AskRecord[] = []
  #next = 0

  constructor(readonly script: AskScript | undefined) {}

  async ask(input: AskInput, scope: AgentsScope): Promise<AskAnswer> {
    const { signal: _local, ...told } = scope
    const refuse = (reason: string): never => {
      this.asks.push({ input, scope: told, answer: null, refused: reason })
      throw new Error(reason)
    }
    const script = this.script
    let entry: AskTapeEntry | undefined
    if (script === undefined) return refuse('Nothing in this test answers ctx.agents.ask: give the kit an `agents` script.')
    if (typeof script === 'function') {
      const said = await script(input)
      entry = typeof said === 'string' ? { text: said } : said
    } else {
      entry = script[this.#next]
      if (!entry) return refuse(`The recorded answers ran out: this is ask ${this.#next + 1}, and ${script.length} were recorded.`)
      this.#next += 1
    }
    if (entry.agent !== undefined && entry.agent !== input.agent) return refuse(`The recording has this ask go to ${entry.agent}, and the plugin asked ${input.agent}.`)
    if (entry.question !== undefined && !input.question.includes(entry.question)) {
      return refuse(`The recording expects a question about ${JSON.stringify(entry.question)}, and the plugin asked ${JSON.stringify(input.question)}.`)
    }
    const answer: AskAnswer = { text: entry.text, agentName: entry.agentName ?? input.agent, truncated: false }
    this.asks.push({ input, scope: told, answer })
    return answer
  }
}
