import { plainAddress, withoutKeys } from '@harnessdesk/protocol'

import type { KnownAgent } from './known-agents.js'
import { providerSettingsOf, type ProviderContext } from './provider.js'

/** An argument that names a model, alone (its value follows) or with it. */
const MODEL_ARG = /^(?:-m|--?(?:[\w-]+-)?model)(=|$)|^model=/i
/** An argument whose value may be a key, by what its name says. */
const KEY_ARG = /^(?:-H|-{0,2}[\w.-]*(?:key|token|secret|password|auth|credential|header)[\w.-]*)(=|$)/i

/** Arguments as they say what is started: no model, and a key by its name alone. */
const plainArgs = (args: readonly string[]): readonly string[] => {
  const out: string[] = []
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at]!
    const model = MODEL_ARG.exec(arg), key = model ? null : KEY_ARG.exec(arg)
    if (key) out.push(key[1] ? arg.slice(0, arg.indexOf('=')) : arg)
    else if (!model) out.push(plainAddress(arg))
    // `--model name` and `--api-key value`: the next argument is the value.
    if ((model ?? key)?.[1] === '' && arg.startsWith('-')) at += 1
  }
  return out
}

/** A variable whose value says where the agent goes, rather than how it behaves. */
const WHERE = /URL|ENDPOINT|HOST|PROVIDER|PROFILE|REGION|HOME|CONFIG|_USE_/i

/** The row's own variables: each by name, but a model's, and the value only of one that says where the agent goes. */
const plainEnv = (env: Readonly<Record<string, unknown>>): readonly string[] => Object.entries(env)
  .filter(([name]) => !/MODEL/i.test(name))
  .map(([name, value]) => WHERE.test(name) && name in withoutKeys({ [name]: '' }) ? `${name}=${plainAddress(String(value))}` : name)
  .sort()

/**
 * How an agent of `agents.json` is set up, as far as it says where its models come from (`AgentRuntime.setupAt`): what
 * the row starts, when it was added, and what the agent's own configuration says of its provider and address. A row
 * the registry keeps up to date names its version in the command, and an update is not another agent, so it is left out.
 */
export const agentSetup = async (
  row: Readonly<Record<string, unknown>>,
  known: Pick<KnownAgent, 'id'> | undefined,
  context: ProviderContext,
  cwd?: string,
): Promise<string> => {
  const registry = row['registry'] as { readonly id?: unknown; readonly version?: unknown } | undefined
  const unversioned = (text: string) => typeof registry?.version === 'string' && registry.version ? text.replaceAll(registry.version, '*') : text
  const args = Array.isArray(row['args']) ? row['args'].filter((one): one is string => typeof one === 'string') : []
  return JSON.stringify({
    template: row['template'] ?? null,
    registry: registry?.id ?? null,
    added: row['addedAt'] ?? null,
    command: typeof row['command'] === 'string' ? unversioned(row['command']) : null,
    args: plainArgs(args).map(unversioned),
    env: plainEnv(typeof row['env'] === 'object' && row['env'] !== null ? row['env'] as Record<string, unknown> : {}),
    settings: await providerSettingsOf(known, context, cwd),
  })
}
