/**
 * A scripted agent that offers its models the way Antigravity's ACP server
 * does: the legacy `models` list names every thinking-level variant
 * ("Gemini 4 Neon (High)"), and the `model` control groups them into one
 * family entry with the full name ("Gemini 4 Neon") beside a `thought_level`
 * control. Neither carries a description for a family entry.
 */
import { createInterface } from 'node:readline'

const FAMILIES = [['gemini-4-carbon', 'Gemini 4 Carbon'], ['gemini-4-neon', 'Gemini 4 Neon'], ['gemini-4-hydrogen', 'Gemini 4 Hydrogen'], ['gemini-4-argon', 'Gemini 4 Argon']]
const LEVELS = [['high', 'High'], ['medium', 'Medium'], ['low', 'Low']]
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const reply = (id, result) => send({ jsonrpc: '2.0', id, result })
const options = () => [
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'gemini-4-carbon',
    options: FAMILIES.map(([value, name]) => ({ value, name })) },
  { id: 'thinking_level', name: 'Thinking Level', category: 'thought_level', type: 'select', currentValue: 'high',
    options: LEVELS.map(([value, name]) => ({ value, name })) },
]
const handlers = {
  initialize: (id) => reply(id, { protocolVersion: 1, agentInfo: { name: 'family-models-acp-agent', version: '1' }, agentCapabilities: { sessionCapabilities: { close: {} }, loadSession: false, promptCapabilities: { image: false } }, authMethods: [] }),
  'session/new': (id) => reply(id, {
    sessionId: 'family-1',
    models: {
      currentModelId: 'gemini-4-carbon-high',
      availableModels: FAMILIES.flatMap(([family, name]) => LEVELS.map(([level, levelName]) => ({ modelId: `${family}-${level}`, name: `${name} (${levelName})`, description: `${name} model with ${level} thinking level` }))),
    },
    configOptions: options(),
  }),
  'session/close': (id) => reply(id, {}),
}
createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return
  const message = JSON.parse(line)
  if (message.method === undefined) return
  const handler = handlers[message.method]
  if (handler) handler(message.id, message.params ?? {})
  else if (message.id !== undefined) send({ jsonrpc: '2.0', id: message.id, error: { code: -32600, message: `method not supported: ${message.method}` } })
})
