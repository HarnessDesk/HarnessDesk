/**
 * The model-switch extension to ACP, agent side.
 *
 * When its model declines, Claude Code does the same turn again on another one.
 * ACP has no word for that: the options change, and only if the switch lasts,
 * as they do for a person's own pick. So this bridge says which turn moved, to
 * what, and whether what the first model wrote in it was taken back.
 *
 * Copied into `@harnessdesk/transport-acp`, the client half, for the same
 * reason as the strings in `own-turn-wire.ts`. Change one, change the other.
 */
export const MODEL_NOTIFICATION = '_harnessdesk/turn/model'

export interface ModelFallback {
  /** The id Claude Code names the model it went on with by. */
  readonly model: string
  /** False for a sub-agent's or a side question's own switch: the conversation stays on its model. */
  readonly main: boolean
  /** The ids of the messages it took back, or null where it did not say. */
  readonly retracted: readonly string[] | null
}

/** Claude Code's own word that a declined turn was done again on another model, or null for any other message. */
export const modelFallbackOf = (message: unknown): ModelFallback | null => {
  if (typeof message !== 'object' || message === null) return null
  const at = message as Record<string, unknown>
  if (at['type'] !== 'system' || at['subtype'] !== 'model_refusal_fallback' || typeof at['fallback_model'] !== 'string') return null
  const retracted = at['retracted_message_uuids']
  return {
    model: at['fallback_model'],
    // Older CLIs say no scope, and their switch is the conversation's.
    main: at['scope'] !== 'local',
    retracted: Array.isArray(retracted) ? retracted.filter((one): one is string => typeof one === 'string') : null,
  }
}

interface ModelRow { readonly value: string; readonly resolvedModel?: string | null; readonly supportsEffort?: boolean }

/** A model id without the context size some are listed with. */
const bare = (id: string): string => id.replace(/\[[^\]]*\]$/, '')

/**
 * The value the conversation's model list offers for a model Claude Code names
 * by id, and whether that model takes an effort. The id itself where no row is
 * that model; never the default's row, which names a choice and not a model.
 */
export const modelRowOf = (rows: readonly ModelRow[], id: string): { readonly model: string; readonly effortless: boolean } => {
  const row = rows.find((one) => one.value !== 'default' && (one.value === id || bare(one.resolvedModel ?? '') === bare(id)))
  return { model: row?.value ?? id, effortless: row !== undefined && row.supportsEffort !== true }
}

/** A line Claude Code wrote beside the answer, without the markup that set it apart inside one. */
export const plainLine = (text: string): string =>
  text.trim().split('\n').map((line) => line.replace(/^>\s?/, '')).join('\n').replace(/\*\*([^*\n]+)\*\*/g, '$1').trim()
