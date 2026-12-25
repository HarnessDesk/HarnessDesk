import { createHash } from 'node:crypto'

import type { HarnessContext, HarnessPlugin } from '@harnessdesk/cordis-host'
import { bareToolName, DESK_TOOL_CEILINGS } from '@harnessdesk/protocol'

import { PerSession } from './session-state.js'

/**
 * Policies that catch an agent going in circles.
 *
 * DeepSeek Harness splits these across `dsh-repeat-tool-reminder` and
 * `dsh-tool-call-timeout-policy`. They are grouped here because they answer one
 * question — is this turn still making progress — and because a user deciding
 * whether to enable "guardrails" is making one decision, not two.
 *
 * Nothing here denies. A policy that blocks work on a heuristic is worse than
 * the loop it was trying to stop; these escalate to the user instead.
 */

interface Config {
  readonly repeatThreshold?: number
  readonly warnAfterCalls?: number
}

/** A stable key for "the same call again", ignoring key order in the arguments. */
export const callSignature = (tool: string, args: unknown): string => {
  const normalise = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(normalise)
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, entry]) => [key, normalise(entry)]),
      )
    }
    return value
  }
  return `${tool}::${JSON.stringify(normalise(args))}`
}

// Some tools are available to readers but still advance work, record an outcome or ask someone to act.
const READ_CEILING_ACTIONS = new Set([
  'claim_work', 'claim_next', 'complete_claim', 'release_claim', 'run_check',
  'record_review', 'raise_finding', 'repair_finding', 'decide_finding',
  'ask_agent', 'report_play_finding', 'browser_handoff', 'deliver_files',
])

const inspectionTools = new Set(Object.values(DESK_TOOL_CEILINGS).flatMap(tools =>
  Object.keys(tools).filter(name => tools[name] === 'read' && !READ_CEILING_ACTIONS.has(name)),
))

export const guardrailsPlugin: HarnessPlugin = {
  manifest: {
    id: 'guardrails',
    name: 'Guardrails',
    description: 'Notices when a turn repeats itself or runs unusually long, and asks you.',
    permissions: {},
    configSchema: {
      type: 'object',
      properties: {
        repeatThreshold: {
          type: 'number',
          title: 'Identical calls before asking',
          description: 'How many times in a row the same call may repeat before you are consulted.',
        },
        warnAfterCalls: {
          type: 'number',
          title: 'Tool calls in a turn before asking',
        },
      },
    },
  },
  plugin: {
    name: 'guardrails',
    inject: ['hooks'],
    apply(ctx: HarnessContext, config: Config) {
      const repeatThreshold = Math.max(config?.repeatThreshold ?? 3, 2)
      const warnAfter = Math.max(config?.warnAfterCalls ?? 300, 5)

      /* Per conversation, not per process: the kernel is one instance for the
         whole application, so a shared counter meant one turn starting anywhere
         cleared everyone's, and concurrent calls from different conversations
         all incremented the same total. */
      const sessions = new PerSession(() => ({
        counts: new Map<string, { count: number; digest?: string }>(),
        last: '',
        streak: 0,
        callsThisTurn: 0,
        warnedAboutLength: false,
      }))

      ctx.hooks.register({
        event: 'preTurn',
        handle: (invocation) => {
          // Counters are per turn: a repeat across turns is the user asking
          // again, which is not a loop.
          sessions.reset(invocation.scope)
        },
      })

      ctx.hooks.register({
        event: 'preToolUse',
        priority: 50,
        handle: (invocation) => {
          const state = sessions.get(invocation.scope)
          state.callsThisTurn += 1
          const previous = state.last
          state.last = ''

          if (state.callsThisTurn === warnAfter && !state.warnedAboutLength) {
            state.warnedAboutLength = true
            return {
              decision: 'ask',
              reason: `This turn has made ${warnAfter} tool calls. Continue?`,
            }
          }

          if (!invocation.toolName) return
          let key: string
          try {
            key = callSignature(invocation.toolName, invocation.arguments)
          } catch {
            // Arguments too deep to normalize still count toward the turn total.
            return { decision: 'allow' }
          }
          state.streak = key === previous ? state.streak + 1 : 1
          state.last = key
          // An observation made after other work checks what changed. Only
          // actions accumulate repeats across intervening calls.
          const inspection = inspectionTools.has(bareToolName(invocation.toolName))
          const repeat = state.counts.get(key) ?? { count: 0 }
          if (!inspection) repeat.count += 1
          state.counts.set(key, repeat)
          const seen = repeat.count

          // Ask once at the threshold, so one loop produces one prompt.
          if (state.streak === repeatThreshold || (seen === repeatThreshold * 4 && state.streak < repeatThreshold)) {
            return {
              decision: 'ask',
              reason: state.streak === repeatThreshold
                ? `\`${invocation.toolName}\` has been called ${state.streak} times in a row with identical arguments. It may be stuck.`
                : `\`${invocation.toolName}\` has been called ${seen} times in this turn with identical arguments. It may be stuck.`,
            }
          }
          return
        },
      })

      ctx.hooks.register({
        event: 'postToolUse',
        handle: ({ toolName, arguments: args, result, scope }) => {
          if (!toolName || !result) return
          const state = sessions.get(scope)
          try {
            const key = callSignature(toolName, args)
            const repeat = state.counts.get(key)
            if (!repeat) return
            const digest = createHash('sha256').update(JSON.stringify(result)).digest('hex').slice(0, 32)
            // The next check runs before its answer arrives. Start the count
            // over when an observed answer shows the tool made progress.
            if (repeat.digest !== undefined && repeat.digest !== digest) {
              repeat.count = 1
              if (state.last === key) state.streak = 1
            }
            repeat.digest = digest
          } catch {
            // An answer we cannot compare leaves the call counted by its arguments.
          }
        },
      })
    },
  },
}
