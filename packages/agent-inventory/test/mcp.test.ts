import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  applyMcpEdit,
  canonicalMcp,
  canHostMcp,
  decodeMcpEntry,
  decodeRawMcpEntry,
  OPENCODE_MCP_KEY,
  parseJsonConfig,
  readRawMcpEntry,
  type McpServerSpec,
} from '../src/mcp.js'

/**
 * The codec's contract is "faithful, or refuse" — a field it cannot carry must
 * fail the decode so the copy is refused, never dropped and written as a
 * different server. These are the ways it used to drop instead.
 */

test('a non-string arg refuses the decode rather than dropping the whole args list', () => {
  const raw = JSON.stringify({ command: 'node', args: ['server.js', 8080] })
  assert.equal(decodeRawMcpEntry(raw, 'json', 'db', 'claude'), null)
})

test('a non-string env value refuses the decode rather than dropping the pair', () => {
  const raw = JSON.stringify({ command: 'srv', env: { PORT: 3000, TOKEN: 'abc' } })
  assert.equal(decodeRawMcpEntry(raw, 'json', 'x', 'claude'), null)
})

test('a TOML args array this reader cannot parse refuses rather than dropping args', () => {
  const raw = 'command = "npx"\nargs = ["--filter", "items[0]"]'
  assert.equal(decodeRawMcpEntry(raw, 'toml', 'github', 'codex'), null)
})

test('a TOML env key the encoder would mangle refuses the decode', () => {
  const raw = 'command = "srv"\nenv = { API-KEY = "s3cr3t" }'
  assert.equal(decodeRawMcpEntry(raw, 'toml', 'x', 'codex'), null)
})

test('a stdio server with faithful args and env decodes', () => {
  const raw = 'command = "npx"\nargs = ["-y", "pkg"]\nenv = { TOKEN = "abc" }'
  const spec = decodeRawMcpEntry(raw, 'toml', 'ok', 'codex')
  assert.deepEqual(spec, { name: 'ok', transport: 'stdio', command: 'npx', args: ['-y', 'pkg'], env: { TOKEN: 'abc' } })
})

test('a server named `constructor` reads back null, not a prototype value', () => {
  const text = JSON.stringify({ mcpServers: { other: { command: 'x' } } })
  assert.equal(readRawMcpEntry(text, 'json', 'mcpServers', 'constructor'), null)
  assert.equal(decodeMcpEntry(text, 'json', 'mcpServers', 'constructor', 'claude'), null)
})

test('a server named `__proto__` is written as an own key, changing the file', () => {
  const spec: McpServerSpec = { name: '__proto__', transport: 'stdio', command: 'x' }
  const next = applyMcpEdit('{}', 'json', 'mcpServers', '__proto__', spec, 'claude')
  const parsed = JSON.parse(next) as { mcpServers: Record<string, unknown> }
  assert.ok(Object.hasOwn(parsed.mcpServers, '__proto__'))
})

test('a TOML table header with a trailing comment is found, so no duplicate is appended', () => {
  const text = '[mcp_servers.linear]  # work account\ncommand = "npx"\n'
  assert.notEqual(readRawMcpEntry(text, 'toml', 'mcp_servers', 'linear'), null)
  const next = applyMcpEdit(text, 'toml', 'mcp_servers', 'linear', {
    name: 'linear',
    transport: 'stdio',
    command: 'npx-2',
  }, 'codex')
  assert.equal(next.match(/\[mcp_servers\.linear\]/g)?.length, 1)
})

test('removing a TOML block keeps the comment that belongs to the next server', () => {
  const text = [
    '[mcp_servers.a]',
    'command = "x"',
    '',
    '# the shared staging server',
    '[mcp_servers.b]',
    'command = "y"',
    '',
  ].join('\n')
  const next = applyMcpEdit(text, 'toml', 'mcp_servers', 'a', null, 'codex')
  assert.match(next, /# the shared staging server/)
  assert.match(next, /\[mcp_servers\.b\]/)
  assert.doesNotMatch(next, /\[mcp_servers\.a\]/)
})

test('a TOML table with quoted keys and whitespace is located for an edit', () => {
  const text = '[ "mcp_servers" . \'linear\' ] # work account\ncommand = "original"\n'
  assert.equal(decodeMcpEntry(text, 'toml', 'mcp_servers', 'linear', 'codex')?.command, 'original')
  const next = applyMcpEdit(text, 'toml', 'mcp_servers', 'linear', {
    name: 'linear', transport: 'stdio', command: 'replacement',
  }, 'codex')
  assert.doesNotMatch(next, /original/)
  assert.equal(decodeMcpEntry(next, 'toml', 'mcp_servers', 'linear', 'codex')?.command, 'replacement')
})

test('a TOML removal includes its subtables and preserves other servers between them', () => {
  const text = '[mcp_servers.first]\ncommand = "a"\n\n[mcp_servers.second]\ncommand = "b"\n\n[mcp_servers.first.env]\nEXAMPLE = "one"\n'
  const raw = readRawMcpEntry(text, 'toml', 'mcp_servers', 'first')
  assert.match(raw ?? '', /EXAMPLE/)
  assert.doesNotMatch(raw ?? '', /mcp_servers\.second/)
  const next = applyMcpEdit(text, 'toml', 'mcp_servers', 'first', null, 'codex')
  assert.equal(readRawMcpEntry(next, 'toml', 'mcp_servers', 'first'), null)
  assert.equal(decodeMcpEntry(next, 'toml', 'mcp_servers', 'second', 'codex')?.command, 'b')
})

test('editing a TOML declaration treats nested multiline arrays as values', () => {
  const block = '[mcp_servers.first]\ncommand = "a"\nextra = [\n  [1], # nested value\n  ["["]\n]\n'
  const neighbor = '[mcp_servers.second]\ncommand = "b"\nextra = [\n  [2]\n]\n'
  const text = `${block}\n${neighbor}`
  assert.equal(readRawMcpEntry(text, 'toml', 'mcp_servers', 'first'), block.trimEnd())
  assert.equal(applyMcpEdit(text, 'toml', 'mcp_servers', 'first', null, 'codex'), `\n${neighbor}`)
  assert.equal(applyMcpEdit(text, 'toml', 'mcp_servers', 'first', {
    name: 'first', transport: 'stdio', command: 'replacement',
  }, 'codex'), `[mcp_servers.first]\ncommand = "replacement"\n\n${neighbor}`)
})

for (const body of [
  '[mcp_servers.first]\ncommand = "a"\n[mcp_servers.first.env]\nEXAMPLE = "one"\n',
  '[mcp_servers.first]\nurl = "https://example.com/mcp"\n[mcp_servers.first.http_headers]\nEXAMPLE = "one"\n',
  '[mcp_servers.first]\ncommand = "a"\nenv.EXAMPLE = "one"\n',
  '[mcp_servers.first]\ncommand = "a"\nstartup_timeout_sec = 10\n',
  '[mcp_servers.first]\ncommand = "a"\n[mcp_servers.first]\ncommand = "b"\n',
  '[[mcp_servers.first]]\ncommand = "a"\n',
  '[mcp_servers.first.env]\ncommand = "not-the-command"\n',
]) test(`the canonical TOML codec refuses a declaration it cannot carry: ${body.replaceAll('\n', ' ').trim()}`, () => {
  assert.equal(decodeMcpEntry(body, 'toml', 'mcp_servers', 'first', 'codex'), null)
  assert.equal(decodeRawMcpEntry(body, 'toml', 'first', 'codex'), null)
})

test('reading a TOML server refuses a direct table combined with a dotted parent assignment', () => {
  const text = '[mcp_servers]\nfirst.env.EXAMPLE = "one"\n[mcp_servers.first]\ncommand = "a"\n'
  assert.equal(decodeMcpEntry(text, 'toml', 'mcp_servers', 'first', 'codex'), null)
})

test('the canonical TOML codec preserves scalar escapes and own environment keys', () => {
  const text = '[mcp_servers.first]\ncommand = "command\\"with-quote"\nenv = { __proto__ = "same\\tvalue" }\n'
  assert.deepEqual(decodeMcpEntry(text, 'toml', 'mcp_servers', 'first', 'codex'), {
    name: 'first', transport: 'stdio', command: 'command"with-quote', env: { ['__proto__']: 'same\tvalue' },
  })
})

test('the same server spelled in two dialects has one canonical form', () => {
  const claude = decodeRawMcpEntry(
    JSON.stringify({ command: 'npx', args: ['-y', 'srv'], env: { A: '1', B: '2' } }),
    'json',
    'srv',
    'claude',
  )
  const codex = decodeRawMcpEntry('command = "npx"\nargs = ["-y", "srv"]\nenv = { B = "2", A = "1" }', 'toml', 'srv', 'codex')
  assert.ok(claude && codex)
  assert.equal(canonicalMcp(claude), canonicalMcp(codex))
})

test('TOML pass-through names round-trip, affect identity, and cannot be silently moved to JSON', () => {
  const spec = decodeRawMcpEntry('command = "node"\nargs = ["demo.js"]\nenv_vars = ["TOKEN", "REGION"]\nenv = { LITERAL = "${UNCHANGED}" }', 'toml', 'probe', 'codex')
  assert.ok(spec)
  assert.deepEqual(spec.envVars, ['TOKEN', 'REGION'])
  assert.deepEqual(spec.env, { LITERAL: '${UNCHANGED}' })
  const written = applyMcpEdit(null, 'toml', 'mcp_servers', 'probe', spec, 'codex')
  assert.deepEqual(decodeMcpEntry(written, 'toml', 'mcp_servers', 'probe', 'codex'), spec)
  assert.notEqual(canonicalMcp(spec), canonicalMcp({ ...spec, envVars: ['OTHER'] }))
  assert.equal(canonicalMcp(spec), canonicalMcp({ ...spec, envVars: ['REGION', 'TOKEN'] }))
  assert.equal(canHostMcp('claude', spec).ok, false)
  assert.equal(canHostMcp('cursor', spec).ok, false)
  assert.equal(canHostMcp('gemini', spec).ok, false)
})

test('a TOML env table keeps a ${VAR} value and ignores a trailing comment with braces', () => {
  const spec = decodeRawMcpEntry('command = "node"\nenv = { A = "${X}", B = "a}b" } # {note}', 'toml', 'probe', 'codex')
  assert.ok(spec)
  assert.deepEqual(spec.env, { A: '${X}', B: 'a}b' })
  assert.equal(decodeRawMcpEntry('command = "node"\nenv = { A = "x"', 'toml', 'probe', 'codex'), null, 'an unclosed table refuses')
})

test('malformed TOML env_vars refuse rather than silently dropping pass-through names', () => {
  for (const value of ['["TOKEN", 12]', '["TOKEN"', '[{ name = "TOKEN", source = "remote" }]']) {
    assert.equal(decodeRawMcpEntry(`command = "node"\nenv_vars = ${value}`, 'toml', 'probe', 'codex'), null)
  }
})

for (const [label, raw] of [
  ['multiline trailing comma', '[\n  "A",\n  "B",\n]'],
  ['single-quoted strings', "['A', 'B']"],
  ['comments inside the array', '[\n # names to forward\n "A", # first name\n "B",\n]'],
  ['quoted delimiters', `["A#B", 'C]D', "E,F"]`],
] as const) test(`Codex env_vars accepts ${label} and round-trips it`, () => {
  const spec = decodeRawMcpEntry(`command = "node"\nenv_vars = ${raw}`, 'toml', 'probe', 'codex')
  assert.ok(spec)
  const expected = label === 'quoted delimiters' ? ['A#B', 'C]D', 'E,F'] : ['A', 'B']
  assert.deepEqual(spec.envVars, expected)
  const encoded = applyMcpEdit(null, 'toml', 'mcp_servers', 'probe', spec, 'codex')
  assert.deepEqual(decodeMcpEntry(encoded, 'toml', 'mcp_servers', 'probe', 'codex')?.envVars, expected)
})

test('Codex env_vars refuses malformed separators, strings and trailing junk', () => {
  for (const raw of ['["A" "B"]', '[,"A"]', '["A",,"B"]', '["A]', '["A"] junk', '["A"\ncommand = "other"']) {
    assert.equal(decodeRawMcpEntry(`command = "node"\nenv_vars = ${raw}`, 'toml', 'probe', 'codex'), null, raw)
  }
})

test('OpenCode: local and remote servers decode from its own spelling, and a 2.x name wins over a 1.x one (#2415)', () => {
  const text = JSON.stringify({ mcp: {
    timeout: { catalog: 1 },
    shop: { type: 'local', command: ['old'] },
    servers: {
      shop: { type: 'local', command: ['node', 'shop.js'], environment: { PORT: '3000' }, disabled: false },
      docs: { type: 'remote', url: 'https://docs.example.com/mcp', headers: { Authorization: '{env:TOKEN}' } },
      bad: { type: 'local', command: [] },
    },
  } })
  assert.deepEqual(decodeMcpEntry(text, 'json', OPENCODE_MCP_KEY, 'shop', 'opencode'), {
    name: 'shop', transport: 'stdio', command: 'node', args: ['shop.js'], env: { PORT: '3000' },
  })
  assert.deepEqual(decodeMcpEntry(text, 'json', OPENCODE_MCP_KEY, 'docs', 'opencode'), {
    name: 'docs', transport: 'http', url: 'https://docs.example.com/mcp', headers: { Authorization: '{env:TOKEN}' },
  })
  assert.equal(decodeMcpEntry(text, 'json', OPENCODE_MCP_KEY, 'bad', 'opencode'), null, 'an empty command refuses')
  assert.equal(decodeMcpEntry(text, 'json', OPENCODE_MCP_KEY, 'timeout', 'opencode'), null, 'a setting is not a server')
})

test('OpenCode: removing the last server leaves no empty servers table behind (#2415)', () => {
  const before = JSON.stringify({ mcp: { shop: { type: 'local', command: ['node'] } } }, null, 2)
  const after = JSON.parse(applyMcpEdit(before, 'json', OPENCODE_MCP_KEY, 'shop', null, 'opencode'))
  assert.deepEqual(after, { mcp: {} })
  assert.equal(readRawMcpEntry(JSON.stringify(after), 'json', OPENCODE_MCP_KEY, 'shop'), null)
})

test('OpenCode: an SSE server is refused, a stdio or HTTP one is hosted (#2415)', () => {
  assert.equal(canHostMcp('opencode', { name: 'x', transport: 'sse', url: 'https://x.test/sse' }).ok, false)
  assert.equal(canHostMcp('opencode', { name: 'x', transport: 'http', url: 'https://x.test/mcp' }).ok, true)
  assert.equal(canHostMcp('opencode', { name: 'x', transport: 'stdio', command: 'x' }).ok, true)
})

test('a JSONC read drops comments and trailing commas, never inside strings', () => {
  assert.deepEqual(parseJsonConfig('{\n  // a comment\n  "url": "https://x.test/a//b", /* block */\n  "list": [1, 2,],\n  "s": "a, ]",\n}'), {
    url: 'https://x.test/a//b', list: [1, 2], s: 'a, ]',
  })
  assert.throws(() => parseJsonConfig('{ "a": '))
})

test('OpenCode: writing a server takes its 1.x spelling out, so the file never declares it twice (#2415)', () => {
  const before = JSON.stringify({ mcp: { shop: { type: 'local', command: ['old'], enabled: true }, other: { type: 'remote', url: 'https://x.test' } } })
  const after = JSON.parse(applyMcpEdit(before, 'json', OPENCODE_MCP_KEY, 'shop', { name: 'shop', transport: 'stdio', command: 'node', args: ['shop.js'] }, 'opencode'))
  assert.deepEqual(after, { mcp: { other: { type: 'remote', url: 'https://x.test' }, servers: { shop: { type: 'local', command: ['node', 'shop.js'] } } } })
})

test('environment references are never copied across OpenCode’s spelling line (#2415)', () => {
  const dollar: McpServerSpec = { name: 'x', transport: 'stdio', command: 'x', env: { TOKEN: '${API_KEY}' } }
  assert.equal(canHostMcp('opencode', dollar).ok, false)
  assert.equal(canHostMcp('opencode', { name: 'x', transport: 'http', url: 'https://x.test/mcp', headers: { Authorization: 'Bearer $TOKEN' } }).ok, false)
  const braced: McpServerSpec = { name: 'x', transport: 'stdio', command: 'x', args: ['--key', '{env:API_KEY}'] }
  assert.equal(canHostMcp('claude', braced).ok, false)
  assert.equal(canHostMcp('opencode', braced).ok, true)
  // Cursor's ${env:NAME} is a dollar reference, not OpenCode's.
  assert.equal(canHostMcp('cursor', { name: 'x', transport: 'stdio', command: 'x', env: { A: '${env:A}' } }).ok, true)
})
