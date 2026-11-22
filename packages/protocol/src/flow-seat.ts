import { isKnownEffort } from './agent.js'
import type { FlowSeat } from './flow.js'
import { isBoolean, isString, optional, shape, ValidationError, type Validator } from './validate.js'

/** A structured seat shared by Flow wire requests and Lead assignments; model ids may contain `/`. */
export const flowSeatValidator = shape({
  runtime: (value: unknown, path = '') => {
    const runtime = isString(value, path)
    if (runtime.trim() === '') throw new ValidationError(path, 'expected a non-empty string')
    return runtime
  },
  model: optional(isString),
  effort: optional(isString),
  thinking: optional(isBoolean),
}) as Validator<FlowSeat>

/**
 * An effort the compact spec reads after a model: a level the table names, or
 * `default`, the runtime's own default that seats have always been able to
 * name (`claude-code=opus/default`).
 */
const isSeatEffort = (word: string): boolean => word === 'default' || isKnownEffort(word)

/**
 * `cursor=gpt-5.3-codex/xhigh+thinking` — the same grammar the desk's own casts use.
 * A model id may contain `/`: `opencode=opencode-go/kimi-k3.1-pro/high` is model
 * `opencode-go/kimi-k3.1-pro` at effort `high`, and without the last part it is
 * the model alone. An effort the table does not know cannot be told from part
 * of a model, so a seat that needs one is written as a map.
 */
export const parseSeat = (spec: string): FlowSeat | string => {
  const [core, ...switches] = spec.trim().split('+').map((part) => part.trim())
  if (!core) return 'a seat needs at least an agent, like "cursor" or "cursor=gpt-5.3-codex/xhigh"'
  // A model id may itself contain `/` (every OpenCode model is `provider/model`),
  // so the effort is what follows the LAST `/`, and only when it is a known
  // effort level or `default`. Anything else stays part of the model. With no `=MODEL` the
  // slash is unambiguous, so a model-less `runtime/effort` takes whatever effort
  // word the runtime offers (`claude-code/default`).
  const cut = core.lastIndexOf('/')
  const tail = cut === -1 ? '' : core.slice(cut + 1).trim()
  const split = cut !== -1 && (tail === '' || !core.includes('=') || isSeatEffort(tail))
  const head = split ? core.slice(0, cut) : core
  const effort = split ? tail : undefined
  const equals = head.indexOf('=')
  const runtime = equals === -1 ? head : head.slice(0, equals)
  const model = equals === -1 ? undefined : head.slice(equals + 1)
  if (!runtime.trim()) return `"${spec}" does not name an agent before its model`
  const seat: FlowSeat = {
    runtime: runtime.trim(),
    ...(model?.trim() ? { model: model.trim() } : {}),
    ...(effort?.trim() ? { effort: effort.trim() } : {}),
    ...(switches.includes('thinking') ? { thinking: true } : {}),
  }
  const unknown = switches.filter((flag) => flag !== '' && flag !== 'thinking')
  if (unknown.length > 0) {
    return `"+${unknown[0] as string}" is not a switch a seat takes — the only one is +thinking`
  }
  return seat
}

/** How a seat reads back on a page: `cursor=gemini-3.8-flash/high`. */
export const seatSpec = (seat: FlowSeat): string =>
  `${seat.runtime}${seat.model ? `=${seat.model}` : ''}${seat.effort ? `/${seat.effort}` : ''}${
    seat.thinking ? '+thinking' : ''
  }`
